'use strict';
// CommonJS, Node.js built-ins only. Importing this module never runs tools.
const cp = require('node:child_process');
const path = require('node:path');

const WIDTH = 270, HEIGHT = 480;
const EXCLUDE_START = Math.floor(HEIGHT * 0.58);
const EXCLUDE_END = Math.ceil(HEIGHT * 0.78);
const C = Object.freeze({
  WIDTH, HEIGHT, EXCLUDE_START, EXCLUDE_END,
  RETAINED_PIXELS: WIDTH * (HEIGHT - EXCLUDE_END + EXCLUDE_START),
  FPS: 10, DIFFERENCE: 12, WINDOW: 0.5,
  FREEZE_SHARE: 0.0025, MIN_STRETCH: 1,
  OPENING_SECONDS: 2, OPENING_SHARE: 0.01,
  TOOL_TIMEOUT_MS: 240000, MAX_BUFFER: 128 * 1024 * 1024,
  METER_MAX_BUFFER: 150 * 1024 * 1024
});
const USAGE = 'الاستخدام: node scripts/freeze-meter.js <video.mp4> [--json]';

function frameCount(duration, fps = C.FPS) {
  const count = Math.ceil(duration * fps);
  if (!Number.isFinite(duration) || duration <= 0 ||
      !Number.isFinite(fps) || fps <= 0 ||
      !Number.isSafeInteger(count) || count < 1) {
    throw new TypeError('مدة الفيديو أو معدل التحليل غير صالح');
  }
  return count;
}

// Shared helpers retain their original defaults and argument meanings.
// Only analyzeFile opts into strict decoding.
function execute(tool, args, encoding, options = {}) {
  const r = cp.spawnSync(tool, args, {
    encoding, shell: false, windowsHide: true,
    timeout: C.TOOL_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? C.MAX_BUFFER,
    env: options.env ?? process.env
  });
  if (r.error) throw new Error(`${tool}: ${r.error.message}`);
  if (r.status !== 0) {
    const tail = String(r.stderr || '').trim().split(/\r?\n/).slice(-5).join(' ');
    throw new Error(`${tool} exited ${r.status}: ${tail || r.signal || 'unknown error'}`);
  }
  return r;
}
function rawFrames(bytes, width, height, duration, fps) {
  const size = width * height;
  if (!bytes.length || bytes.length % size) throw new Error('Incomplete raw frames');
  // Buffer views avoid expanding tens of millions of pixels into JS numbers.
  return Array.from({ length: bytes.length / size }, (_, i) =>
    [i / fps, bytes.subarray(i * size, (i + 1) * size)])
    .filter(x => x[0] < duration);
}
function grayFrames(file, index, duration, fps, filter = 'format=gray', options = {}) {
  const limit = options.frameLimit;
  const bounds = limit === undefined ? [] :
    ['-t', String(duration), '-frames:v', String(limit)];
  const r = execute('ffmpeg', [
    '-nostdin', '-hide_banner', '-nostats', '-v', 'error',
    ...(options.strictDecode ? ['-xerror'] : []),
    '-i', file,
    '-map', `0:${index}`, '-an', '-vf',
    `setpts=PTS-STARTPTS,fps=${fps}:round=up:eof_action=pass,` +
    `scale=${C.WIDTH}:${C.HEIGHT}:flags=area,${filter}`,
    ...bounds,
    '-c:v', 'rawvideo', '-pix_fmt', 'gray', '-threads:v', '1',
    '-f', 'rawvideo', 'pipe:1'
  ], null, options);
  if (options.strictDecode && String(r.stderr || '').trim()) {
    const tail = String(r.stderr).trim().split(/\r?\n/).slice(-5).join(' ');
    throw new Error(`فشل فك ترميز الفيديو: ${tail}`);
  }
  if (limit !== undefined) {
    const frameSize = C.WIDTH * C.HEIGHT;
    const len = r.stdout instanceof Uint8Array ? r.stdout.length : -1;
    if (len < frameSize || len % frameSize !== 0 ||
        len < (limit - 1) * frameSize || len > limit * frameSize) {
      throw new Error('تغطية فك الترميز غير مكتملة أو حجم الخرج غير صالح');
    }
  }
  return rawFrames(r.stdout, C.WIDTH, C.HEIGHT, duration, fps);
}

function validatePixels(pixels) {
  if (!(pixels instanceof Uint8Array) || pixels.length !== C.WIDTH * C.HEIGHT) {
    throw new TypeError('إطار رمادي غير صالح أو مبتور');
  }
}
function changedShare(a, b) {
  validatePixels(a);
  validatePixels(b);
  let changed = 0;
  for (let y = 0; y < C.HEIGHT; y++) {
    if (y >= C.EXCLUDE_START && y < C.EXCLUDE_END) continue;
    const end = (y + 1) * C.WIDTH;
    for (let p = y * C.WIDTH; p < end; p++) {
      if (Math.abs(a[p] - b[p]) > C.DIFFERENCE) changed++;
    }
  }
  return changed / C.RETAINED_PIXELS;
}

// Frames use the existing helper's [seconds, gray8 pixels] representation.
function frameReadings(frames, duration) {
  const count = frameCount(duration);
  if (!Array.isArray(frames) || frames.length !== count) {
    throw new TypeError('تغطية الإطارات غير مكتملة');
  }
  for (let i = 0; i < count; i++) {
    const row = frames[i];
    if (!Array.isArray(row) || row.length !== 2 || row[0] !== i / C.FPS ||
        row[0] >= duration) {
      throw new TypeError('توقيت الإطارات غير صالح؛ يجب أن يبدأ من الصفر');
    }
    validatePixels(row[1]);
  }
  return frames.slice(1).map(([t, pixels], i) => ({
    t, changeShare: changedShare(frames[i][1], pixels)
  }));
}
function average(values) {
  if (!values.length) return null;
  if (values.every(value => value === values[0])) return values[0];
  // Compensated summation avoids cancellation from centering on the first value.
  let sum = 0, correction = 0;
  for (const value of values) {
    const adjusted = value - correction;
    const next = sum + adjusted;
    correction = (next - sum) - adjusted;
    sum = next;
  }
  return sum / values.length;
}

/*
 * Comparison (i-1 -> i) belongs to the HALF-OPEN window containing the later
 * frame timestamp i/10: [k/2, (k+1)/2). Frame zero is only the baseline.
 * Thus [0, 0.5) has four comparisons; ordinary later windows have five.
 * Window bounds describe these aligned bins, clipped to the known duration.
 * Stretch/opening means average their comparisons, not their window means.
 * Complete opening coverage means duration >= 2 and all expected decoded
 * frames are present; its readings have 0 < t < 2 (19 comparisons).
 */
function summarizeReadings(readings, duration) {
  const expected = frameCount(duration) - 1;
  if (!Array.isArray(readings) || readings.length !== expected ||
      readings.some((x, i) => !x || x.t !== (i + 1) / C.FPS ||
        !Number.isFinite(x.changeShare) || x.changeShare < 0 || x.changeShare > 1)) {
    throw new TypeError('قراءات التغيّر غير صالحة أو غير مكتملة');
  }
  const bins = Array.from({ length: Math.ceil(duration / C.WINDOW) }, (_, i) => ({
    start: i * C.WINDOW,
    end: Math.min((i + 1) * C.WINDOW, duration),
    values: []
  }));
  for (const reading of readings) {
    bins[Math.floor(reading.t / C.WINDOW)].values.push(reading.changeShare);
  }
  const windows = bins.map(b => ({
    start: b.start, end: b.end, duration: b.end - b.start,
    comparisonCount: b.values.length, changeShare: average(b.values)
  }));

  // Stretch bounds are sampled estimates, separate from the aligned bins above.
  // Integer s selects [s/10, min((s+5)/10, duration)); frame zero is baseline.
  // Every failed window ends its candidate, even if candidate bounds overlap.
  // Average each comparison in the candidate's union exactly once.
  const windowSamples = C.WINDOW * C.FPS;
  const stretches = [];
  let run = null;
  const finish = () => {
    if (!run) return;
    const start = run.startIndex / C.FPS;
    const end = Math.min(run.endIndex / C.FPS, duration);
    // Compare endpoints derived from integer indices: 2.3 - 1.3 rounds below 1.
    // Keep the actual clipped end so a sub-second tail never rounds up.
    if (end >= (run.startIndex + C.MIN_STRETCH * C.FPS) / C.FPS) {
      const values = readings.slice(
        Math.max(0, run.startIndex - 1), run.endIndex - 1
      ).map(x => x.changeShare);
      stretches.push({
        start, end, duration: end - start, changeShare: average(values)
      });
    }
    run = null;
  };
  for (let startIndex = 0; startIndex <= expected; startIndex++) {
    const endIndex = Math.min(startIndex + windowSamples, expected + 1);
    const values = readings.slice(
      Math.max(0, startIndex - 1), endIndex - 1
    ).map(x => x.changeShare);
    if (values.length && average(values) < C.FREEZE_SHARE) {
      if (!run) run = { startIndex, endIndex };
      else run.endIndex = endIndex;
    } else finish();
  }
  finish();

  const openingValues = readings.filter(x => x.t < C.OPENING_SECONDS)
    .map(x => x.changeShare);
  const complete = duration >= C.OPENING_SECONDS;
  const openingShare = complete ? average(openingValues) : null;
  return {
    duration,
    readings: readings.map(x => ({ ...x })),
    windows, stretches,
    opening: {
      start: 0, end: Math.min(duration, C.OPENING_SECONDS), complete,
      comparisonCount: openingValues.length,
      expectedComparisonCount: C.OPENING_SECONDS * C.FPS - 1,
      changeShare: openingShare,
      belowThreshold: complete && openingShare < C.OPENING_SHARE
    }
  };
}
function measureFrames(frames, duration) {
  return {
    fps: C.FPS, width: C.WIDTH, height: C.HEIGHT,
    excludedRows: { start: C.EXCLUDE_START, endExclusive: C.EXCLUDE_END },
    retainedPixelCount: C.RETAINED_PIXELS,
    ...summarizeReadings(frameReadings(frames, duration), duration)
  };
}

// Synchronous API: metadata is supplied by the caller; no ffprobe is run.
// env is the child tools' environment, including PATH.
function analyzeFile(file, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('خيارات تحليل الملف غير صالحة');
  }
  const { duration, streamIndex, env = process.env } = options;
  const count = frameCount(duration);
  if (typeof file !== 'string' || !file.trim() || file.includes('\0') ||
      !Number.isSafeInteger(streamIndex) || streamIndex < 0 ||
      !env || typeof env !== 'object' || Array.isArray(env) ||
      Object.values(env).some(v => v !== undefined && typeof v !== 'string')) {
    throw new TypeError('مسار الملف أو فهرس الفيديو أو بيئة الأدوات غير صالح');
  }
  const bytes = count * C.WIDTH * C.HEIGHT;
  // 120 seconds at 10 fps needs 155,520,000 stdout bytes; reserve stderr room.
  if (!Number.isSafeInteger(bytes) || bytes + 65536 > C.METER_MAX_BUFFER) {
    throw new RangeError('حجم الفيديو يتجاوز حد ذاكرة فك الترميز');
  }
  const input = path.resolve(file);
  return {
    file: input,
    ...measureFrames(grayFrames(input, streamIndex, duration, C.FPS,
      'format=gray', {
        env, frameLimit: count, maxBuffer: C.METER_MAX_BUFFER, strictDecode: true
      }), duration)
  };
}

function freezeWarnings(result) {
  const warnings = result.stretches.map(x =>
    `${x.start.toFixed(2)}–${x.end.toFixed(2)} ث: الصورة شبه ثابتة لمدة ` +
    `${x.duration.toFixed(2)} ث؛ نسبة التغيّر ${(100 * x.changeShare).toFixed(4)}%`);
  const opening = result.opening;
  if (!opening.complete) {
    warnings.push(`0.00–${opening.end.toFixed(2)} ث: تغطية البداية غير كافية؛ ` +
      'يلزم ثانيتان كاملتان');
  } else if (opening.belowThreshold) {
    warnings.push(`0.00–2.00 ث: متوسط تغيّر البداية ` +
      `${(100 * opening.changeShare).toFixed(4)}%، أقل من 1%`);
  }
  return warnings;
}
function formatMeasurement(result) {
  const opening = result.opening.complete
    ? `متوسط تغيّر أول ثانيتين ${(100 * result.opening.changeShare).toFixed(4)}%`
    : 'تغطية البداية غير كافية';
  return `${result.stretches.length} مقطع شبه ثابت لمدة ثانية أو أكثر؛ ${opening}`;
}
function parseArgs(args) {
  let file, json = false;
  for (const arg of args) {
    if (arg === '--json' && !json) json = true;
    else if (arg && !arg.startsWith('--') && file === undefined) file = arg;
    else throw new Error(USAGE);
  }
  if (!file) throw new Error(USAGE);
  return { file, json };
}
function main(args = process.argv.slice(2), env = process.env) {
  try {
    const { file, json } = parseArgs(args);
    const input = path.resolve(file);
    const probe = JSON.parse(execute('ffprobe', [
      '-v', 'error', '-show_format', '-show_streams', '-of', 'json', input
    ], 'utf8', { env }).stdout);
    const video = probe.streams?.find(s =>
      s.codec_type === 'video' && !s.disposition?.attached_pic);
    if (!video) throw new Error('لا يوجد مسار فيديو صالح');
    const streamDuration = Number(video.duration);
    const duration = Number.isFinite(streamDuration) && streamDuration > 0
      ? streamDuration : Number(probe.format?.duration);
    const result = analyzeFile(input, { duration, streamIndex: video.index, env });
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const warnings = freezeWarnings(result);
      console.log(`قياس التجمّد: ${warnings.length ? 'WARN' : 'PASS'}`);
      console.log(formatMeasurement(result));
      for (const warning of warnings) console.log(`تنبيه: ${warning}`);
    }
    return 0;
  } catch (error) {
    const message = String(error?.message ?? error).replace(/\s+/g, ' ');
    console.error(`تعذّر قياس التجمّد: ${message}`);
    return 1;
  }
}

module.exports = {
  C, execute, rawFrames, grayFrames,
  changedShare, frameReadings, summarizeReadings, measureFrames, analyzeFile,
  freezeWarnings, formatMeasurement, parseArgs, main
};
if (require.main === module) process.exitCode = main();

