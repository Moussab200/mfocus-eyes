'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { viewFilm, localPath, readLocal } = require('./lib/eyes-viewer');

/*
 * States: prepared -> created -> written -> flushed -> closed -> committed.
 * A closed file may retry promotion after transient Windows sharing errors.
 * Failures before commitment lead to cleanup and a thrown error.
 * Preconditions: a local destination and an immutable copy of the bytes.
 * Postcondition: the destination contains exactly those bytes.
 * Invariants: write only an exclusively owned adjacent temporary file;
 * change the destination only by rename after flush and close.
 * Eventually: commit, or exhaust bounded retries, clean up and report failure.
 */
function atomicWrite(destination, value) {
  if (typeof destination !== 'string' || !destination.trim() ||
      (typeof value !== 'string' && !Buffer.isBuffer(value))) {
    throw new Error('مسار التقرير أو محتواه غير صالح.');
  }

  const target = path.resolve(destination);
  const bytes = Buffer.from(value);
  fs.mkdirSync(path.dirname(target), { recursive: true });

  try {
    if ((fs.statSync(target).mode & 0o222) === 0) {
      throw new Error('وجهة التقرير للقراءة فقط.');
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const temporary = `${target}.tmp-${randomUUID()}`;
  let descriptor;
  let owned = false;

  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    owned = true;

    let offset = 0;
    while (offset < bytes.length) {
      const remaining = bytes.length - offset;
      const written = fs.writeSync(descriptor, bytes, offset, remaining);
      if (!Number.isSafeInteger(written) || written <= 0 || written > remaining) {
        throw new Error('تعذر إكمال كتابة التقرير.');
      }
      offset += written;
    }

    fs.fsyncSync(descriptor);
    const closing = descriptor;
    descriptor = undefined;
    fs.closeSync(closing);

    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.renameSync(temporary, target);
        owned = false;
        break;
      } catch (error) {
        if (process.platform !== 'win32' || attempt >= 6 ||
            !['EACCES', 'EPERM', 'EBUSY'].includes(error?.code)) {
          throw error;
        }
        Atomics.wait(
          new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 * (2 ** attempt)
        );
      }
    }
  } catch (error) {
    const failures = [error];

    if (descriptor !== undefined) {
      const closing = descriptor;
      descriptor = undefined;
      try {
        fs.closeSync(closing);
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }

    if (owned) {
      try {
        fs.unlinkSync(temporary);
      } catch (cleanupError) {
        if (cleanupError?.code !== 'ENOENT') failures.push(cleanupError);
      }
    }

    if (failures.length > 1) {
      const failure = new AggregateError(
        failures, 'تعذر حفظ التقرير وتنظيف ملفه المؤقت.', { cause: error }
      );
      failure.code = 'eyes_report_cleanup_failed';
      throw failure;
    }

    throw error;
  }
}

function invalid() {
  return new Error(
    'الاستخدام: node scripts/eyes.js <film.mp4> [--out dir] [--script script.json] [--backend codex|none]'
  );
}

function parseArgs(argv) {
  if (!Array.isArray(argv) || !argv.length ||
      typeof argv[0] !== 'string' || !argv[0].trim() ||
      argv[0].startsWith('--')) throw invalid();
  const result = { file: argv[0], out: undefined, script: undefined, backend: 'codex' };
  const seen = new Set();
  for (let i = 1; i < argv.length; i += 2) {
    const flag = argv[i];
    if (!['--out', '--script', '--backend'].includes(flag) ||
        seen.has(flag) || typeof argv[i + 1] !== 'string' ||
        !argv[i + 1].trim() || argv[i + 1].startsWith('--')) throw invalid();
    seen.add(flag);
    result[flag.slice(2)] = argv[i + 1];
  }
  if (!['codex', 'none'].includes(result.backend)) throw invalid();
  return result;
}

function runLocal(tool, args, options = {}) {
  const maximum = options.maxBuffer ?? 4 * 1024 * 1024;
  const timeout = options.timeout ?? 120000;
  if (!['ffprobe', 'ffmpeg'].includes(tool) || !Array.isArray(args) ||
      args.some(arg => typeof arg !== 'string' || /[\0\r\n]/u.test(arg)) ||
      !Number.isSafeInteger(maximum) || maximum < 1 || maximum > 512 * 1024 * 1024 ||
      !Number.isSafeInteger(timeout) || timeout < 1) {
    return Promise.reject(new Error('طلب الوسائط أو حدوده غير صالحة.'));
  }
  return new Promise((resolve, reject) => {
    execFile(process.platform === 'win32' ? `${tool}.exe` : tool, args, {
      encoding: options.encoding === null ? null : 'utf8',
      shell: false,
      windowsHide: true,
      timeout: Math.min(timeout, 120000),
      maxBuffer: maximum,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error('تعذر تشغيل أداة الوسائط المحلية.'));
        return;
      }
      resolve({ status: 0, code: 0, signal: null, stdout, stderr });
    });
  });
}

function mediaInput(file) {
  return [
    '-protocol_whitelist', 'file',
    '-format_whitelist', 'mov',
    '-enable_drefs', '0',
    '-use_absolute_path', '0',
    '-f', 'mov', '-i', file.replace(/\\/gu, '/'),
  ];
}

function selectedVideo(probe) {
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const videos = streams.filter(stream =>
    stream?.codec_type === 'video' && !stream.disposition?.attached_pic);
  const defaults = videos.filter(stream => stream.disposition?.default === 1);
  const video = videos.length === 1 ? videos[0] :
    defaults.length === 1 ? defaults[0] : null;
  if (!video || !Number.isSafeInteger(video.index) || video.index < 0 ||
      streams.filter(stream => stream?.index === video.index).length !== 1 ||
      !Number.isFinite(Number(video.duration)) || Number(video.duration) <= 0 ||
      Number(video.duration) > 256 || !Number.isSafeInteger(Number(video.nb_frames)) ||
      Number(video.nb_frames) < 1 || Number(video.nb_frames) > 100000 ||
      !Number.isSafeInteger(video.width) || video.width < 1 ||
      !Number.isSafeInteger(video.height) || video.height < 1) {
    throw new Error('مدة مسار الفيديو أو عدد إطاراته أو أبعاده غير متاحة بوضوح.');
  }
  return {
    duration: Number(video.duration),
    frameCount: Number(video.nb_frames),
    streamIndex: video.index,
    width: video.width,
    height: video.height,
  };
}

async function main(argv, capabilities = {}) {
  try {
    const args = parseArgs(argv);
    const file = localPath(args.file);
    if (path.extname(file).toLowerCase() !== '.mp4') throw invalid();
    const videoSha256 = readLocal(file, 4 * 1024 * 1024 * 1024, true);
    const outDir = localPath(args.out ?? path.join(
      path.dirname(file), `${path.basename(file, path.extname(file))}-eyes`
    ));
    let script = {};
    if (args.script) {
      script = JSON.parse(readLocal(args.script, 8 * 1024 * 1024).toString('utf8'));
      if (!script || typeof script !== 'object' || Array.isArray(script)) {
        throw new Error('ملف النص غير صالح.');
      }
    }
    const mediaRunner = capabilities.runLocal ?? runLocal;
    const response = await mediaRunner('ffprobe', [
      '-v', 'error', ...mediaInput(file), '-show_streams', '-of', 'json',
    ]);
    if (response?.code !== 0 ||
        (typeof response.stderr !== 'string' && !Buffer.isBuffer(response.stderr)) ||
        String(response.stderr).trim()) {
      throw new Error('تعذر فحص مسارات الفيلم.');
    }
    const probe = JSON.parse(response.stdout);
    const input = selectedVideo(probe);
    const report = await viewFilm({
      file, outDir, input, probe, script, videoSha256, backend: args.backend,
    }, {
      ...capabilities,
      visualContext: {
        ...capabilities.visualContext,
        runFfmpeg: capabilities.visualContext?.runFfmpeg ??
          ((toolArgs, spawnOptions) => mediaRunner('ffmpeg', toolArgs, spawnOptions)),
      },
      audioContext: {
        ...capabilities.audioContext,
        runtime: capabilities.audioContext?.runtime ?? {
          ffmpeg: outputArgs => mediaRunner('ffmpeg', [
            '-nostdin', '-hide_banner', '-nostats',
            ...mediaInput(file), ...outputArgs,
          ], { maxBuffer: 32 * 1024 * 1024 }),
        },
      },
    });
    if (typeof report?.markdown !== 'string' || !Array.isArray(report.defects)) {
      throw new Error('تقرير المشاهدة ناقص أو غير صالح.');
    }

    const markdown = report.markdown;
    const serializedDefects = `${JSON.stringify(report.defects, null, 2)}\n`;
    const savedDefects = JSON.parse(serializedDefects);
    if (!Array.isArray(savedDefects) ||
        savedDefects.length !== report.defects.length ||
        savedDefects.some(row =>
          !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error('قائمة العيوب ناقصة أو غير صالحة.');
    }

    const blocking = report.defects.some(row => row.severity === 'blocking');
    const warnings = report.defects.filter(row => row.severity === 'warning').length;
    const errors = report.defects.filter(row => row.severity === 'error').length;
    const score = Math.max(0, (blocking ? 6 : 10) - warnings * 0.3 - errors);

    atomicWrite(path.join(outDir, 'viewer-timeline.md'), markdown);
    atomicWrite(path.join(outDir, 'defects.json'), serializedDefects);
    process.stdout.write('حُفظ تقرير المشاهدة والعيوب.\n');
    process.stdout.write(`درجة المشاهد ESTIMATE: ${score.toFixed(1)}/10.\n`);
    return 0;
  } catch (error) {
    const refused = error?.code === 'authentication_refused' ||
      error?.status === 401 || error?.status === 403 ||
      error?.statusCode === 401 || error?.statusCode === 403 ||
      /USER_INACTIVE/iu.test(String(error?.code ?? ''));
    process.stderr.write(refused
      ? 'رُفض الحساب؛ توقف التشغيل.\n'
      : error?.code === 'eyes_report_cleanup_failed'
        ? 'تعذر حفظ التقرير وتنظيف ملفه المؤقت.\n'
        : 'تعذر إكمال المشاهدة. تحقق من المدخلات وأدوات الوسائط المحلية.\n');
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}

module.exports = { parseArgs, main, atomicWrite };

