#!/usr/bin/env node
// scripts/video-lint.js — فحص تلقائي قبل النشر للشورتس العمودية، بيلقط عيبين بنتشرحلهم:
// (1) FROZEN — ذيل أو وسط متجمد: أي مقطع أطول من 2.0 ثانية الصورة ثابتة (freezedetect، فوق منطقة الترجمات المحروقة)
// (2) EMPTY-OPENING — تحذير للمراجعة: تقارب درجات الرمادي بأول 3 ثوانٍ لا يثبت فراغ البداية
// الاستخدام: node scripts/video-lint.js <video.mp4> [--json]
// كود الخروج: 0 بلا فشل مانع وقد توجد تحذيرات، 1 تجمّد مانع، 2 استخدام/تحليل غير مكتمل

const fs = require('fs');
const { spawnSync } = require('child_process');
const { parseFreezedetect, parseProbe, run } = require('../videoQC');

// منطقة القياس: إطار 1080x1920 ناقص شريط الترجمات المحروقة (فوق y=1150 فقط)
const CANVAS_W = 1080;
const CANVAS_H = 1920;
const CAPTION_TOP = 1150;
const CROP_FILTER = `crop=${CANVAS_W}:${CAPTION_TOP}:0:0`;
const FREEZE_FILTER = 'freezedetect=noise=-50dB:d=2';
const FRAME_W = 108;
const FRAME_H = 115;
const FRAME_BYTES = FRAME_W * FRAME_H; // 12420 بايت للإطار الرمادي الواحد
const OPENING_SAMPLES = 3;  // إطارات عند 0.0 و1.0 و2.0 ثانية
const FLAT_TOLERANCE = 6;   // ±6 حول اللون الرمادي الأكثر شيوعاً
const FLAT_SHARE_LIMIT = 0.55; // أكثر من 55% درجات رمادية متقاربة = تحذير للمراجعة

/**
 * نسبة البكسلات ضمن ±FLAT_TOLERANCE من اللون الأكثر شيوعاً بالإطار.
 * pure: (Buffer رمادي) -> عدد من 0 لـ 1
 */
function flatShare(buf) {
  if (!buf || !buf.length) return 0;
  const n = Math.min(buf.length, FRAME_BYTES);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[buf[i]]++;
  let mode = 0;
  let modeCount = 0;
  for (let v = 0; v < 256; v++) {
    if (hist[v] > modeCount) { modeCount = hist[v]; mode = v; }
  }
  let near = 0;
  for (let v = Math.max(0, mode - FLAT_TOLERANCE); v <= Math.min(255, mode + FLAT_TOLERANCE); v++) {
    near += hist[v];
  }
  return near / n;
}

/**
 * تحذير EMPTY-OPENING لأسوأ عينة تتجاوز العتبة؛ ليس دليلاً على فراغ البداية.
 * pure: samples = [{ t, share }]
 */
function openingFindings(samples) {
  const offenders = (samples || []).filter(s => s.share > FLAT_SHARE_LIMIT);
  if (!offenders.length) return [];
  const worst = offenders.reduce((a, b) => (b.share > a.share ? b : a));
  return [`EMPTY-OPENING ${worst.t.toFixed(1)}s ${Math.round(worst.share * 100)}% flat — تحذير: تقارب درجات الرمادي قد يعكس خلفية سادة ولا يثبت فراغ البداية؛ افحص وضوح الآلية عند هذا الوقت.`];
}

/**
 * فترات التجممد من stderr مع إغلاق الذيل المتجمد عند نهاية الملف:
 * ffmpeg ما بيطبع freeze_end إذا التجممد لحد آخر فريم، فبنقله عند مدة الملف.
 * pure: (stderr, duration) -> [{ start, end, duration }]
 */
function freezeIntervals(stderr, duration) {
  const detectionLog = String(stderr || '').split(/\r?\n/).filter(line =>
    /(?:lavfi\.freezedetect\.)?freeze_(?:start|end|duration):/.test(line)
  ).join('\n');
  const parsed = parseFreezedetect(detectionLog);
  const intervals = Array.isArray(parsed) ? parsed : [];
  const starts = [...detectionLog.matchAll(/freeze_start:\s*(\S+)/g)];
  if (!starts.length || !Number.isFinite(duration)) return intervals;
  const lastStart = Number(starts[starts.length - 1][1]);
  if (!Number.isFinite(lastStart) || lastStart >= duration) return intervals;
  if (!intervals.some(iv => iv.start === lastStart)) {
    intervals.push({ start: lastStart, end: duration, duration: duration - lastStart });
  }
  return intervals;
}

/** أسطر FROZEN من فترات التجممد. pure */
function freezeFindings(intervals) {
  return (intervals || []).map(iv =>
    `FROZEN ${iv.start.toFixed(1)}-${iv.end.toFixed(1)}s (${iv.duration.toFixed(1)}s)`);
}

/** الفحص الكامل: أبعاد ومدة → تجممد فوق الترجمات → 3 عينات رمادية للبداية → الملاحظات */
async function lintVideo(videoPath) {
  if (!videoPath || typeof videoPath !== 'string') {
    throw new Error('expected a path to an .mp4 file, got: ' + String(videoPath));
  }
  videoPath = require('path').resolve(videoPath);
  let stat;
  try {
    stat = fs.statSync(videoPath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error(`ملف مش موجود: ${videoPath}`);
    }
    throw err;
  }
  if (!stat.isFile()) {
    throw new Error(`expected a regular video file: ${videoPath}`);
  }

  const { stdout } = await run('ffprobe', [
    '-protocol_whitelist', 'file,pipe',
    '-f', 'mov',
    '-v', 'error',
    '-show_entries', 'stream=codec_type,width,height,duration:format=duration',
    '-of', 'json', videoPath,
  ]);
  const probe = parseProbe(stdout);
  if (!Number.isFinite(probe.width) || probe.width <= 0 ||
      !Number.isFinite(probe.height) || probe.height <= 0 ||
      !Number.isFinite(probe.videoDur) || probe.videoDur <= 0) {
    throw new Error('ffprobe returned invalid video dimensions or duration');
  }
  // مدخلات مش 1080x1920 بينضبطوا للقياس القياسي قبل القص
  const preScale = (probe.width === CANVAS_W && probe.height === CANVAS_H)
    ? '' : `scale=${CANVAS_W}:${CANVAS_H},`;

  const freeze = await run('ffmpeg', [
    '-protocol_whitelist', 'file,pipe',
    '-f', 'mov',
    '-nostdin', '-hide_banner', '-nostats', '-an', '-i', videoPath,
    '-vf', `${preScale}${CROP_FILTER},setpts=PTS-STARTPTS,${FREEZE_FILTER}`,
    '-f', 'null', '-',
  ]);
  const freezes = freezeIntervals(freeze.stderr, probe.videoDur);
  const findings = freezeFindings(freezes);
  const expectedOpeningSamples = Math.min(OPENING_SAMPLES, Math.ceil(probe.videoDur));

  const raw = spawnSync('ffmpeg', [
    '-protocol_whitelist', 'file,pipe',
    '-f', 'mov',
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-an', '-i', videoPath,
    '-frames:v', String(OPENING_SAMPLES),
    '-vf', `${preScale}${CROP_FILTER},setpts=PTS-STARTPTS,fps=1:start_time=0:round=up:eof_action=pass,scale=${FRAME_W}:${FRAME_H}`,
    '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
  ], {
    maxBuffer: 50 * 1024 * 1024,
    timeout: 120000,
    killSignal: 'SIGKILL',
    windowsHide: true,
  });
  if (raw.error || raw.status !== 0 || !Buffer.isBuffer(raw.stdout) ||
      raw.stdout.length !== expectedOpeningSamples * FRAME_BYTES) {
    const detail = raw.error ? raw.error.message : (raw.stderr || '').toString().trim();
    const fallback = raw.signal
      ? `ffmpeg terminated by signal ${raw.signal}`
      : raw.status !== 0
        ? `ffmpeg exited with status ${raw.status}`
        : 'incomplete or missing raw video frames';
    throw new Error(`ffmpeg ما عرفش يسحب إطارات البداية من ${videoPath}: ${(detail || fallback).slice(0, 300)}`);
  }
  const samples = [];
  for (let i = 0; i < OPENING_SAMPLES && (i + 1) * FRAME_BYTES <= raw.stdout.length; i++) {
    samples.push({ t: i, share: flatShare(raw.stdout.subarray(i * FRAME_BYTES, (i + 1) * FRAME_BYTES)) });
  }
  findings.push(...openingFindings(samples));

  return {
    videoPath, findings,
    measurements: {
      probe, freezes, openingSamples: samples,
      expectedOpeningSamples,
      decodedOpeningSamples: raw.stdout.length / FRAME_BYTES,
      analysis: {
        width: CANVAS_W, height: CANVAS_H, cropHeight: CAPTION_TOP,
        frameWidth: FRAME_W, frameHeight: FRAME_H,
        sourcePixelsPerAnalysisPixelX: probe.width / CANVAS_W,
        sourcePixelsPerAnalysisPixelY: probe.height / CANVAS_H,
        sourceCropHeight: probe.height * CAPTION_TOP / CANVAS_H,
        timestampOrigin: 'first decoded video frame'
      }
    },
    limits: {
      freeze: { noise: '-50dB', minimumSeconds: 2 },
      opening: {
        maximumSamples: OPENING_SAMPLES,
        sampleTimesSeconds: samples.map(sample => sample.t),
        flatTolerance: FLAT_TOLERANCE,
        maximumFlatShare: FLAT_SHARE_LIMIT,
        failureComparison: '>',
        severity: 'warning'
      }
    },
    limitations: [
      'يقاس التجمّد فوق شريط الترجمة فقط؛ التجمّد داخل الشريط غير مشمول.',
      'فحص البداية يستخدم حتى ثلاث عينات رمادية صغيرة؛ تقارب الرمادي قد يعكس خلفية سادة ولا يثبت فراغ البداية أو وضوح المحتوى أو صحة الحركة.',
      'تُحوّل إطارات الملف النهائي داخلياً إلى 1080×1920 قبل القص؛ هذا التحويل لا يثبت صلاحية أبعاد النشر.',
      'ارتفاع القص الأصلي المعروض مكافئ نسبي؛ القص الفعلي يُنفّذ بعد التحجيم.'
    ]
  };
}

 // ═══════════════ CLI ═══════════════
function safeDiagnostic(value) {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, ' ');
}

function main(argv) {
  const args = argv || [];
  const paths = args.filter(a => a !== '--json');
  const videoPath = paths[0];
  const json = args.includes('--json');
  if (typeof videoPath !== 'string' || !videoPath || paths.length !== 1 || videoPath.startsWith('--')) {
    console.error('الاستخدام: node scripts/video-lint.js <video.mp4> [--json]');
    process.exitCode = 2;
    return;
  }
  const started = Date.now();
  lintVideo(videoPath)
    .then(({ findings }) => {
      const sec = ((Date.now() - started) / 1000).toFixed(1);
      if (json) {
        console.log(JSON.stringify({ findings }, null, 2));
      } else {
        for (const f of findings) console.log(f);
      }
      if (findings.some(f => typeof f !== 'string' || !f.startsWith('EMPTY-OPENING '))) {
        process.exitCode = 1;
      } else {
        process.exitCode = 0;
        if (!json) {
          // بوضع json الstdout لازم يضل JSON صرف — سطور المرحلة على stderr
          console.error(`✅ video-lint: ${safeDiagnostic(videoPath)} ${findings.length ? 'تحذير يحتاج مراجعة' : 'نظيف'}`);
          console.error(`STAGE video-lint +${sec}s`);
        }
      }
    })
    .catch(err => {
      const detail = safeDiagnostic(err?.message || err);
      console.error('❌ [video-lint] ' + detail);
      console.error(`FAIL video-lint: ${detail}`);
      process.exitCode = 2;
    });
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = {
  CANVAS_W,
  CANVAS_H,
  CAPTION_TOP,
  FRAME_W,
  FRAME_H,
  FLAT_TOLERANCE,
  FLAT_SHARE_LIMIT,
  flatShare,
  openingFindings,
  freezeIntervals,
  freezeFindings,
  lintVideo,
  main,
};
