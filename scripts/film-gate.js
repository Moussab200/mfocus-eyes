'use strict';
// film-gate.js — CommonJS, Node.js built-ins, ffmpeg/ffprobe on PATH.
const C = Object.freeze({
  WIDTH: 1080, HEIGHT: 1920, MIN_DURATION: 15, MAX_DURATION: 60, MIN_FPS: 24,
  RESOLUTION_PROFILES: Object.freeze([
    Object.freeze({ width: 1080, height: 1920 }),
    Object.freeze({ width: 2160, height: 3840 })
  ]),
  ANALYSIS_FPS: 8, ANALYSIS_WIDTH: 270, ANALYSIS_HEIGHT: 480,
  STATIC_THRESHOLD: 0.8, MAX_STATIC_RATIO: 0.20, MAX_STATIC_STRETCH: 3,
  MOTION_WINDOW: 0.25, ACTIVE_YDIF: 0.5, MIN_ACTIVE_RATIO: 0.60,
  MAX_INACTIVE_STRETCH: 1.5,
  FREEZE_NOISE: '-50dB', FREEZE_MIN: 2, MAX_FREEZE: 3,
  BLACK_MIN: 0.1, BLACK_PIXEL_THRESHOLD: 0.10, BLACK_PICTURE_RATIO: 0.98,
  MAX_BLACK: 0.5, SILENCE_NOISE: '-35dB', SILENCE_MIN: 1.5,
  MAX_SILENT_RATIO: 0.25, MAX_LEADING_SILENCE: 1.5, MAX_QUIET_HOLD: 3,
  MIN_LUFS: -18, MAX_LUFS: -12,
  BOTTOM_START: 0.72, TOP_END: 0.08, MID_START: 0.35, MID_END: 0.65,
  MID_EDGE_THRESHOLD: 18, JUMP_MULTIPLIER: 6, MAX_JUMPS: 6,
  ABRUPT_SECONDS_PER_CUT: 5, ABRUPT_WARN_MIN: 4,
  JUMP_GROUP_GAP: 0.5, TIME_EPS: 0.001,
  // Based on the supplied judge observations; execution on real renders is UNVERIFIED.
  // Drift distances are original-video pixels over one second.
  DRIFT_FPS: 1, DRIFT_FLAT_TOLERANCE: 2, DRIFT_MIN_AREA: 0.025,
  DRIFT_MIN_FILL: 0.65, DRIFT_MIN_PIXELS: 0.5, DRIFT_MAX_PIXELS: 10,
  DRIFT_MAX_ERROR: 1.5, DRIFT_MIN_SECONDS: 3,
  CAPTION_BOTTOM_START: 0.80,
  CAPTION_BRIGHT_LUMA: 200, CAPTION_DARK_LUMA: 90,
  CAPTION_MIN_HEIGHT: 0.008, CAPTION_MAX_HEIGHT: 0.055,
  CAPTION_MIN_WIDTH: 0.18, CAPTION_MAX_MISPLACED_RATIO: 0.30,
  CAPTION_MIN_WORDS: 3, CAPTION_MAX_FRAGMENT_RATIO: 0.40,
  // Preserve horizontal resolution; distances below are original-video pixels.
  LOOP_WIDTH: 180, LOOP_HEIGHT: 232, LOOP_STRIPS: 8,
  LOOP_CHANGE_LUMA: 4, LOOP_MAX_ERROR: 12,
  LOOP_BACKTRACK_PIXELS: 40, LOOP_MIN_FORWARD_PIXELS: 1,
  LOOP_STEADY_STEPS: 3, LOOP_MAX_RESETS: 2,
  // ffmpeg full-frame scene score; confirmed returns override apparent cuts.
  LOOP_SCENE_SCORE: 0.35,
  // ESTIMATE: compare decoded endpoints with their native neighboring frames/samples.
  // Visual: boundary MAE >6x adjacent median, with a 0.5-luma denominator floor.
  // Motion: velocity difference >1.5x mean absolute incoming/outgoing velocity.
  // Audio: boundary difference >6x adjacent p95, floor 1/32768 full scale;
  // use 256 decoded sample frames at each end, independently for every channel.
  // Strict comparisons request owner review; none certifies seamlessness.
  REPLAY_FRAMES: 4, REPLAY_VISUAL_RATIO: 6, REPLAY_LUMA_FLOOR: 0.5,
  REPLAY_MOTION_RATIO: 1.5, REPLAY_AUDIO_RATIO: 6,
  REPLAY_AUDIO_FLOOR: 1 / 32768, REPLAY_AUDIO_WINDOW: 256,
  TOOL_TIMEOUT_MS: 240000, MAX_BUFFER: 128 * 1024 * 1024
});
const {
  execute, rawFrames, grayFrames, analyzeFile, freezeWarnings, formatMeasurement
} = require('./freeze-meter.js');
const fs = require('node:fs');
const path = require('node:path');
const { measureCaptionDwell } = require('./lib/film-caption-check');
const NUM = '[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?';
const USAGE = 'Usage: node film-gate.js <video.mp4> [--json out.json]';
const CAPTION_USAGE = `${USAGE} [--caption-band <min>-<max>]`;
const PROFILE_USAGE = 'استخدم --profile short أو --profile film.';
const DURATION_PROFILES = Object.freeze({
  short: Object.freeze({ min: C.MIN_DURATION, max: C.MAX_DURATION }),
  film: Object.freeze({ min: 40, max: 120 })
});
const report = {
  file: null, thresholds: C, checks: [], failures: [], warnings: [],
  limitations: [
    'Caption localization uses outlined yellow/white text-shaped components, not OCR; diagram labels can confound it.',
    'Speaking means outside detected silence; voice narration and absence of music are unverified.',
    'Motion and jump metrics use scaled frames at 8 fps; adjacent spikes are grouped into events.',
    'Backdrop registration compares one-second pairs; local loop tracking uses 8 fps; occlusion and featureless regions can escape detection.',
    'Scene boundaries and local backward shifts are heuristic; intentional local reversals can resemble loop resets.',
    'Thresholds reflect supplied judge observations; synthetic tests, ffmpeg filter negotiation and lanes-big1/2/3 outcomes are UNVERIFIED here.',
    'أبعاد التحليل ثابتة؛ مسافات الانزلاق والرجوع تُحسب ببكسلات الملف الفعلي. قد تفوت التفاصيل الأصغر من دقة التحليل.',
    'حد الإعادة يقارن إطارات الملف النهائي دون تغيير معدلها، بعد تصغيرها وتحويلها إلى الرمادي؛ قد تفوت تغيّرات اللون والتفاصيل الدقيقة.',
    'استبعاد الترجمة وتتبع الحركة الأفقية تقدير ESTIMATE؛ المطابقات المتاحة تغطي شرائط محدودة ولا تثبت السلاسة أو صحة الفيزياء.',
    'الصوت يقارن أول وآخر عينات المسار المفكوكة لكل قناة؛ محاذاة المسارات وفجوات توقيت الحاوية غير متحقق منها. اكتمال القياسات لا يثبت اكتمال الاستمرارية.'
  ]
};
let jsonPath;

function run(tool, args) {
  return execute(tool, args, 'utf8');
}

function ff(file, args) {
  return run('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', '-v', 'info',
    '-i', file, ...args]);
}
function add(name, status, detail, data) {
  report.checks.push({ name, status, detail, data });
}
function fail(reason) { report.failures.push(reason); }
function warn(reason) { report.warnings.push(reason); }
function median(xs) {
  const a = [...xs].sort((a, b) => a - b), n = a.length;
  return n ? (a[Math.floor(n / 2)] + a[Math.floor((n - 1) / 2)]) / 2 : NaN;
}
function abruptAllowed(duration) {
  return Math.max(C.MAX_JUMPS, Math.ceil(duration / C.ABRUPT_SECONDS_PER_CUT));
}
function abruptVerdict(count, duration) {
  if (count > abruptAllowed(duration)) return 'FAIL';
  return count >= C.ABRUPT_WARN_MIN ? 'WARN' : 'PASS';
}
function rational(s) {
  const [a, b = '1'] = String(s || '').split('/');
  return Number(b) ? Number(a) / Number(b) : NaN;
}
function acceptsResolution(width, height) {
  return C.RESOLUTION_PROFILES.some(profile =>
    width === profile.width && height === profile.height);
}
function analysisPixelScale(sourceWidth, analysisWidth) {
  if (!Number.isFinite(sourceWidth) || sourceWidth <= 0) {
    throw new TypeError('عرض الفيديو الأصلي غير صالح للتحليل.');
  }
  return sourceWidth / analysisWidth;
}
function profileLimits(profile) {
  if (typeof profile !== 'string' || !Object.hasOwn(DURATION_PROFILES, profile)) {
    throw new Error(PROFILE_USAGE);
  }
  return DURATION_PROFILES[profile];
}
function supportsDuration(duration, { min, max }) {
  return duration >= min && duration <= max;
}
function inspectGateProbe(probe, profile = 'short') {
  const limits = profileLimits(profile);
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const video = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find(s => s.codec_type === 'audio');
  const duration = Number(probe?.format?.duration || video?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Cannot determine duration');
  const fps = rational(video?.avg_frame_rate) || rational(video?.r_frame_rate);
  const problems = [];
  if (!video || !acceptsResolution(video.width, video.height)) problems.push('wrong resolution');
  if (!supportsDuration(duration, limits)) {
    problems.push(profile === 'short' ? 'duration outside 15–60s' :
      `نمط الفيلم يدعم مدة من ${limits.min}–${limits.max} ثانية.`);
  }
  if (!audio) problems.push('missing audio');
  if (!Number.isFinite(fps) || fps < C.MIN_FPS) problems.push('fps below 24 or unknown');
  return { video, audio, duration, fps, problems };
}
function rangesText(xs) {
  return xs.length ? xs.map(x => `${x.start.toFixed(2)}–${x.end.toFixed(2)}s`).join(', ') : 'none';
}
function intervals(log, prefix, duration) {
  const re = new RegExp(`\\b${prefix}_(start|end)\\s*[:=]\\s*(${NUM})`, 'gi');
  const result = [];
  let start = null, m;
  const push = end => {
    const a = Math.max(0, Math.min(duration, start ?? 0));
    const b = Math.max(a, Math.min(duration, end));
    if (b > a) result.push({ start: a, end: b });
    start = null;
  };
  while ((m = re.exec(log))) {
    if (m[1].toLowerCase() === 'start') {
      if (start === null) start = Number(m[2]);
    } else push(Number(m[2]));
  }
  if (start !== null) push(duration);
  result.sort((a, b) => a.start - b.start);
  return result.reduce((out, x) => {
    const last = out[out.length - 1];
    if (last && x.start <= last.end + C.TIME_EPS) last.end = Math.max(last.end, x.end);
    else out.push({ ...x });
    return out;
  }, []);
}
function audioMetrics(audioLog, duration) {
  if (typeof audioLog !== 'string' || !Number.isFinite(duration) || duration <= 0) {
    throw new Error('فحص الصوت غير مكتمل: سجل التحليل أو المدة غير صالح');
  }
  const silent = intervals(audioLog, 'silence', duration);
  const silentRatio = silent.reduce((n, x) => n + x.end - x.start, 0) / duration;
  const leading = silent[0]?.start <= C.TIME_EPS ? silent[0].end : 0;
  const failures = [], warnings = [];
  if (silentRatio > C.MAX_SILENT_RATIO || leading > C.MAX_LEADING_SILENCE + C.TIME_EPS) {
    failures.push('excess silence');
  }

  const header = [...audioLog.matchAll(
    /^\[(?:Parsed_)?loudnorm(?:_\d+)? @ [^\]\r\n]+\][ \t]*\r?$/gm
  )].at(-1);
  const start = header ? header.index + header[0].length :
    [...audioLog.matchAll(/^[ \t]*\{/gm)].at(-1)?.index;
  const match = start !== undefined && audioLog.slice(start)
    .match(/^\s*(\{[^{}]*\})[ \t]*(?:\r?\n|$)/);
  let measurements;
  try {
    measurements = JSON.parse(match ? match[1] : '');
  } catch {
    throw new Error('فحص الصوت غير مكتمل: بيانات loudnorm مفقودة أو غير صالحة');
  }
  const read = key => {
    const value = measurements[key], text = String(value);
    if (typeof value === 'string' && text.toLowerCase() === '-inf') return -Infinity;
    if ((typeof value !== 'string' && typeof value !== 'number') ||
        text !== text.trim() || !new RegExp(`^${NUM}$`).test(text) ||
        !Number.isFinite(Number(value))) {
      throw new Error(`فحص الصوت غير مكتمل: قيمة ${key} مفقودة أو غير صالحة`);
    }
    return Number(value);
  };
  const lufs = read('input_i'), truePeak = read('input_tp');
  if (truePeak === -Infinity && lufs !== -Infinity) {
    throw new Error('فحص الصوت غير مكتمل: قياس الذروة -inf لا يطابق شدة الصوت');
  }
  if (lufs < C.MIN_LUFS || lufs > C.MAX_LUFS) {
    warnings.push(`integrated loudness ${lufs} LUFS outside -18..-12`);
  }
  if (truePeak >= 0) {
    failures.push(`ذروة الصوت ${truePeak} dBTP تبلغ حد 0 dBTP أو تتجاوزه`);
  } else if (truePeak > -1.5) {
    warnings.push(`ذروة الصوت ${truePeak} dBTP تتجاوز الهدف -1.5 dBTP`);
  }
  return {
    status: failures.length ? 'FAIL' : warnings.length ? 'WARN' : 'PASS',
    detail: `${(silentRatio * 100).toFixed(1)}% silent, leading ${leading.toFixed(2)}s, ` +
      `${lufs} LUFS, ${truePeak} dBTP`,
    data: {
      silent, silentRatio, leading,
      integratedLUFS: Number.isFinite(lufs) ? lufs : String(lufs),
      truePeakDBTP: Number.isFinite(truePeak) ? truePeak : String(truePeak)
    },
    failures, warnings
  };
}

function quietHoldMetrics(scenes, silent) {
  const threshold = C.MAX_QUIET_HOLD;
  const limitation =
    'الصمت المكتشف وحدود اللقطات لا يثبتان ما إذا كان الشرح يضيف معلومات.';
  const data = {
    thresholdLabel: 'ESTIMATE', threshold, limitation,
    fix: 'Trim this empty hold or bring the next explanatory beat forward.'
  };
  if (silent == null) {
    return {
      status: 'SKIP',
      detail: `ESTIMATE: قياس الوقفات الصامتة غير متاح لغياب الصوت. ${limitation}`,
      data: { ...data, available: false, holds: null }, warnings: []
    };
  }

  const holds = [];
  for (const [i, scene] of scenes.entries()) {
    for (const quiet of silent) {
      const start = Math.max(scene.start, quiet.start);
      const end = Math.min(scene.end, quiet.end);
      const duration = end - start;
      // Compare endpoints so subtraction roundoff does not flag 1.4–4.4.
      if (end > start + threshold) {
        holds.push({
          shot: i + 1, shotStart: scene.start, shotEnd: scene.end,
          start, end, duration
        });
      }
    }
  }
  const warnings = holds.map(hold =>
    `ESTIMATE: اللقطة ${hold.shot}، حدودها ${hold.shotStart}–${hold.shotEnd} ث؛ ` +
    `فترة الصمت ${hold.start}–${hold.end} ث، المدة ${hold.duration} ث، ` +
    `الحد ${threshold.toFixed(1)} ث. ` +
    `اختصر هذه الوقفة الفارغة أو قدّم الجزء التوضيحي التالي. ${limitation}`);
  return {
    status: warnings.length ? 'WARN' : 'PASS',
    detail: warnings.length ? warnings.join('؛ ') :
      `ESTIMATE: لا توجد فترة صمت متصلة داخل لقطة تتجاوز ${threshold.toFixed(1)} ث. ${limitation}`,
    data: { ...data, available: true, holds }, warnings
  };
}

function metadata(log) {
  const frames = [];
  let frame;
  for (const line of log.split(/\r?\n/)) {
    const t = line.match(new RegExp(`\\bpts_time:\\s*(${NUM})`));
    if (t) { frame = { t: Number(t[1]) }; frames.push(frame); }
    const v = line.match(new RegExp(`lavfi\\.signalstats\\.YDIF\\s*=\\s*(${NUM})`));
    if (v && frame) frame.value = Number(v[1]);
  }
  return frames.filter(f => Number.isFinite(f.value));
}
function speaking(t, silent) {
  return !silent.some(x => t >= x.start && t < x.end);
}
function motionBins(samples, duration) {
  if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(samples) || !samples.length) {
    throw new Error('Incomplete per-second motion metrics');
  }
  const bins = Array.from({ length: Math.ceil(duration) }, (_, i) => ({
    start: i, end: Math.min(i + 1, duration), values: []
  }));
  for (const x of samples) bins[Math.floor(x.t)]?.values.push(x.value);
  const covered = duration % 1 ? Math.floor(duration) : bins.length;
  if (!covered || bins.slice(0, covered).some(b => !b.values.length)) {
    throw new Error('Incomplete per-second motion metrics');
  }
  if (duration % 1 && !bins[covered]?.values.length) bins.length = covered;
  return bins;
}
function validateRows(rows, columns, duration, maximum = 255) {
  if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(rows) ||
      !rows.length || columns < 2) throw new TypeError('Invalid numeric samples');
  let previous = -Infinity;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== columns ||
        row.some(v => !Number.isFinite(v)) || row[0] < 0 ||
        row[0] >= duration || row[0] <= previous ||
        row.slice(1).some(v => v < 0 || v > maximum)) {
      throw new TypeError('Invalid numeric samples');
    }
    previous = row[0];
  }
}

/*
 * Gray frames: [seconds, flat Array/Uint8Array, optional excluded bands].
 * Excluded bands are normalized [top, bottom] pairs, including detected captions.
 */
function validateFrames(frames, width, height, duration, fps) {
  if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(frames) ||
      frames.length !== Math.ceil(duration * fps)) {
    throw new TypeError('Incomplete grayscale coverage');
  }
  for (let i = 0; i < frames.length; i++) {
    const row = frames[i], pixels = row?.[1], bands = row?.[2] ?? [];
    if (!Array.isArray(row) || (row.length !== 2 && row.length !== 3) ||
        !Number.isFinite(row[0]) || Math.abs(row[0] - i / fps) > C.TIME_EPS ||
        row[0] >= duration ||
        !(Array.isArray(pixels) || pixels instanceof Uint8Array) ||
        pixels.length !== width * height ||
        (Array.isArray(pixels) &&
          pixels.some(v => !Number.isFinite(v) || v < 0 || v > 255)) ||
        !Array.isArray(bands) || bands.some(b =>
          !Array.isArray(b) || b.length !== 2 ||
          b.some(v => !Number.isFinite(v)) ||
          b[0] < 0 || b[1] > 1 || b[0] >= b[1])) {
      throw new TypeError('Invalid grayscale frames');
    }
  }
}
function grayAt(pixels, width, height, x, y) {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return NaN;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, width - 1), y1 = Math.min(y0 + 1, height - 1);
  const fx = x - x0, fy = y - y0;
  return (1 - fy) * ((1 - fx) * pixels[y0 * width + x0] +
    fx * pixels[y0 * width + x1]) +
    fy * ((1 - fx) * pixels[y1 * width + x0] + fx * pixels[y1 * width + x1]);
}
function bandContains(y, height, bands) {
  return bands.some(([a, b]) => y / height >= a && y / height < b);
}
function boxOverlap(a, b) {
  const intersection = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return intersection / (a.w * a.h + b.w * b.h - intersection || 1);
}

// Flood flat regions, then sample their OUTER edges, not moving objects inside them.
function flatRegions(pixels, width, height, excluded) {
  const labels = new Int32Array(pixels.length);
  const queue = new Int32Array(pixels.length), regions = [];
  for (let y = 0; y < height; y++) {
    if (y / height >= C.CAPTION_BOTTOM_START || bandContains(y, height, excluded)) {
      labels.fill(-1, y * width, (y + 1) * width);
    }
  }
  let id = 0;
  for (let seed = 0; seed < pixels.length; seed++) {
    if (labels[seed]) continue;
    id++;
    const shade = pixels[seed];
    let head = 0, tail = 1;
    let x0 = width, x1 = 0, y0 = height, y1 = 0;
    queue[0] = seed;
    labels[seed] = id;
    const visit = p => {
      if (!labels[p] && Math.abs(pixels[p] - shade) <= C.DRIFT_FLAT_TOLERANCE) {
        labels[p] = id;
        queue[tail++] = p;
      }
    };
    while (head < tail) {
      const p = queue[head++], x = p % width, y = Math.floor(p / width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      if (x > 0) visit(p - 1);
      if (x + 1 < width) visit(p + 1);
      if (y > 0) visit(p - width);
      if (y + 1 < height) visit(p + width);
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (tail < C.DRIFT_MIN_AREA * pixels.length ||
        w < width * 0.18 || h < height * 0.075 ||
        tail / (w * h) < C.DRIFT_MIN_FILL) continue;

    const left = new Int32Array(height).fill(width);
    const right = new Int32Array(height).fill(-1);
    const top = new Int32Array(width).fill(height);
    const bottom = new Int32Array(width).fill(-1);
    for (let k = 0; k < tail; k++) {
      const p = queue[k], x = p % width, y = Math.floor(p / width);
      left[y] = Math.min(left[y], x); right[y] = Math.max(right[y], x);
      top[x] = Math.min(top[x], y); bottom[x] = Math.max(bottom[x], y);
    }
    const features = new Set();
    const edge = (x, y, dx, dy) => {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height ||
          labels[ny * width + nx] === -1 ||
          Math.abs(pixels[y * width + x] - pixels[ny * width + nx]) < 3) return;
      for (let s = -2; s <= 2; s++) {
        const px = x + s * dx, py = y + s * dy;
        if (px >= 0 && px < width && py >= 0 && py < height &&
            labels[py * width + px] !== -1) features.add(py * width + px);
      }
    };
    for (let y = y0; y <= y1; y++) {
      if (right[y] < 0) continue;
      edge(left[y], y, -1, 0); edge(right[y], y, 1, 0);
    }
    for (let x = x0; x <= x1; x++) {
      if (bottom[x] < 0) continue;
      edge(x, top[x], 0, -1); edge(x, bottom[x], 0, 1);
    }
    const all = [...features], count = Math.min(128, all.length);
    if (count < 24) continue;
    regions.push({
      box: { x: x0, y: y0, w, h },
      points: Array.from({ length: count }, (_, k) =>
        all[Math.floor(k * all.length / count)])
    });
  }
  return regions;
}

// Rigid block registration: translation plus rotation, with subpixel refinement.
// scale converts analysis pixels to original-video pixels.
function rigidRegions(a, b, width, height, excluded = [], scale = 1) {
  const matches = [];
  for (const region of flatRegions(a, width, height, excluded)) {
    const { box, points } = region;
    const cx = box.x + (box.w - 1) / 2, cy = box.y + (box.h - 1) / 2;
    const score = (dx, dy, angle) => {
      const radians = angle * Math.PI / 180;
      const cos = Math.cos(radians), sin = Math.sin(radians);
      let error = 0, count = 0;
      for (const p of points) {
        const x = p % width, y = Math.floor(p / width);
        const tx = cx + cos * (x - cx) - sin * (y - cy) + dx;
        const ty = cy + sin * (x - cx) + cos * (y - cy) + dy;
        if (bandContains(ty, height, excluded)) continue;
        const value = grayAt(b, width, height, tx, ty);
        if (!Number.isFinite(value)) continue;
        error += Math.abs(a[p] - value);
        count++;
      }
      return count >= points.length * 0.85 ? error / count : Infinity;
    };
    const still = score(0, 0, 0);
    if (!(still > 0.04)) continue;
    let best = { dx: 0, dy: 0, angle: 0, error: still };
    const consider = (dx, dy, angle) => {
      const error = score(dx, dy, angle);
      if (error < best.error) best = { dx, dy, angle, error };
    };
    for (let angle = -1; angle <= 1; angle++) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) consider(dx, dy, angle);
      }
    }
    const coarse = best;
    for (let da = -0.5; da <= 0.5; da += 0.25) {
      for (let dy = -0.75; dy <= 0.75; dy += 0.25) {
        for (let dx = -0.75; dx <= 0.75; dx += 0.25) {
          consider(coarse.dx + dx, coarse.dy + dy, coarse.angle + da);
        }
      }
    }
    const angle = best.angle * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const distance = Math.max(...[
      [-box.w / 2, -box.h / 2], [box.w / 2, -box.h / 2],
      [-box.w / 2, box.h / 2], [box.w / 2, box.h / 2]
    ].map(([x, y]) => scale * Math.hypot(
      best.dx + (cos - 1) * x - sin * y,
      best.dy + sin * x + (cos - 1) * y)));
    if (distance >= C.DRIFT_MIN_PIXELS && distance < C.DRIFT_MAX_PIXELS &&
        best.error <= C.DRIFT_MAX_ERROR && best.error < still * 0.8 &&
        still - best.error > 0.04) {
      matches.push({ box, ...best, distance });
    }
  }
  return matches;
}

// One-second frame pairs; persistence follows the same flat region across pairs.
function backdropDrift(samples, duration, sourceWidth = C.WIDTH) {
  validateFrames(samples, C.ANALYSIS_WIDTH, C.ANALYSIS_HEIGHT, duration, C.DRIFT_FPS);
  const scale = analysisPixelScale(sourceWidth, C.ANALYSIS_WIDTH);
  const tracks = [];
  for (let i = 0; i + 1 < samples.length; i++) {
    const excluded = [...(samples[i][2] ?? []), ...(samples[i + 1][2] ?? [])];
    const matches = rigidRegions(samples[i][1], samples[i + 1][1],
      C.ANALYSIS_WIDTH, C.ANALYSIS_HEIGHT, excluded, scale);
    const used = new Set();
    for (const match of matches) {
      const track = tracks.find(x => x.last === i - 1 && !used.has(x) &&
        boxOverlap(x.box, match.box) >= 0.5 &&
        Math.abs(x.dx - match.dx) <= 1 &&
        Math.abs(x.dy - match.dy) <= 1 &&
        Math.abs(x.angle - match.angle) <= 0.5);
      if (track) {
        Object.assign(track, match, { end: samples[i + 1][0], last: i });
        used.add(track);
      } else {
        const next = { ...match, start: samples[i][0], end: samples[i + 1][0], last: i };
        tracks.push(next);
        used.add(next);
      }
    }
  }
  const ranges = [];
  for (const x of tracks.filter(x =>
    x.end - x.start > C.DRIFT_MIN_SECONDS + C.TIME_EPS)
    .sort((a, b) => a.start - b.start)) {
    const last = ranges[ranges.length - 1];
    if (last && x.start <= last.end + C.TIME_EPS) last.end = Math.max(last.end, x.end);
    else ranges.push({ start: x.start, end: x.end });
  }
  return { warn: ranges.length > 0, ranges };
}

// Mask values: 0 background, 128 outlined white, 255 outlined yellow.
// Connected components and line geometry reject large diagram shapes and repeated balls.
function captionBox(mask, width, height) {
  const seen = new Uint8Array(mask.length), queue = new Int32Array(mask.length);
  const components = [];
  for (let seed = 0; seed < mask.length; seed++) {
    if (!mask[seed] || seen[seed]) continue;
    let head = 0, tail = 1, yellow = 0;
    let left = width, right = 0, top = height, bottom = 0;
    queue[0] = seed; seen[seed] = 1;
    while (head < tail) {
      const p = queue[head++], x = p % width, y = Math.floor(p / width);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      if (mask[p] > 192) yellow++;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy, q = ny * width + nx;
          if (nx >= 0 && nx < width && ny >= 0 && ny < height &&
              !seen[q] && mask[q]) {
            seen[q] = 1; queue[tail++] = q;
          }
        }
      }
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (tail >= 3 && h >= Math.max(2, height * C.CAPTION_MIN_HEIGHT) &&
        h <= height * C.CAPTION_MAX_HEIGHT && w <= width * 0.65) {
      components.push({ left, right, top, bottom, w, h, count: tail, yellow });
    }
  }
  const lines = [];
  for (const c of components.sort((a, b) => a.top - b.top || a.left - b.left)) {
    const line = lines.find(x =>
      Math.abs(c.top + c.bottom - x.top - x.bottom) <= Math.max(c.h, x.h) * 1.1);
    if (line) {
      line.parts.push(c);
      line.top = Math.min(line.top, c.top);
      line.bottom = Math.max(line.bottom, c.bottom);
      line.h = line.bottom - line.top + 1;
    } else lines.push({ top: c.top, bottom: c.bottom, h: c.h, parts: [c] });
  }
  const candidates = [];
  for (const line of lines) {
    const runs = [];
    for (const c of line.parts.sort((a, b) => a.left - b.left)) {
      const run = runs[runs.length - 1];
      if (run && c.left - run[run.length - 1].right <= line.h * 2.5) run.push(c);
      else runs.push([c]);
    }
    for (const parts of runs) {
      const left = Math.min(...parts.map(x => x.left));
      const right = Math.max(...parts.map(x => x.right));
      const top = Math.min(...parts.map(x => x.top));
      const bottom = Math.max(...parts.map(x => x.bottom));
      const w = right - left + 1, h = bottom - top + 1;
      const count = parts.reduce((n, x) => n + x.count, 0);
      const yellow = parts.reduce((n, x) => n + x.yellow, 0);
      const repeatedBalls = parts.length >= 3 &&
        parts.every(x => x.w / x.h >= 0.65 && x.w / x.h <= 1.5) &&
        Math.max(...parts.map(x => x.w)) <= 1.25 * Math.min(...parts.map(x => x.w)) &&
        Math.max(...parts.map(x => x.h)) <= 1.25 * Math.min(...parts.map(x => x.h));
      if (yellow === 0 || w < width * C.CAPTION_MIN_WIDTH || repeatedBalls ||
          (parts.length < 3 && w < width * 0.30) ||
          count / (w * h) < 0.04 || count / (w * h) > 0.75) continue;
      candidates.push({
        left, right, top, bottom, w, h, count,
        score: h * Math.sqrt(w / width) * (yellow / count >= 0.15 ? 1.15 : 1)
      });
    }
  }
  if (!candidates.length) return null;
  const maximum = Math.max(...candidates.map(x => x.score));
  const main = candidates.filter(x => x.score >= maximum * 0.85)
    .sort((a, b) => b.bottom - a.bottom)[0];
  let top = main.top, bottom = main.bottom;
  for (const c of candidates) {
    const overlap = Math.min(c.right, main.right) - Math.max(c.left, main.left) + 1;
    const gap = Math.max(0, c.top - bottom - 1, top - c.bottom - 1);
    if (c.h >= main.h * 0.8 && c.h <= main.h * 1.25 &&
        gap <= main.h * 1.2 && overlap >= Math.min(c.w, main.w) * 0.25) {
      top = Math.min(top, c.top); bottom = Math.max(bottom, c.bottom);
    }
  }
  return { top: top / height, bottom: (bottom + 1) / height,
    centre: (top + bottom + 1) / (2 * height) };
}

// Rows: [seconds, measured text centre / height, text detected (0 or 1)], at 8 fps.
// Silence is sorted, disjoint [start, end] pairs; partial speech is weighted exactly.
function captionBand(samples, silent, duration, band) {
  validateRows(samples, 3, duration, 1);
  if (samples.length !== Math.ceil(duration * C.ANALYSIS_FPS) ||
      samples.some((x, i) => Math.abs(x[0] - i / C.ANALYSIS_FPS) > C.TIME_EPS ||
        (x[2] !== 0 && x[2] !== 1))) {
    throw new TypeError('Incomplete caption coverage');
  }
  if (!Array.isArray(silent) || silent.some((x, i) =>
    !Array.isArray(x) || x.length !== 2 || x.some(v => !Number.isFinite(v)) ||
    x[0] < 0 || x[1] <= x[0] || x[1] > duration ||
    (i > 0 && x[0] < silent[i - 1][1]))) {
    throw new TypeError('Invalid silence intervals');
  }
  let speechSeconds = 0, misplacedSeconds = 0, detectedSpeechSeconds = 0;
  const suspectSeconds = [];
  for (const [t, centre, detected] of samples) {
    const end = Math.min(t + 1 / C.ANALYSIS_FPS, duration);
    const quiet = silent.reduce((n, [a, b]) =>
      n + Math.max(0, Math.min(end, b) - Math.max(t, a)), 0);
    const speech = Math.max(0, end - t - quiet);
    speechSeconds += speech;
    if (detected) detectedSpeechSeconds += speech;
    const outside = band ? centre < band.min || centre > band.max :
      centre < C.CAPTION_BOTTOM_START;
    if (speech > 0 && detected && outside) {
      misplacedSeconds += speech;
      suspectSeconds.push(t);
    }
  }
  const misplacedRatio = speechSeconds ? misplacedSeconds / speechSeconds : 0;
  return {
    bad: misplacedSeconds > C.CAPTION_MAX_MISPLACED_RATIO * speechSeconds + C.TIME_EPS,
    speechSeconds, detectedSpeechSeconds, misplacedSeconds, misplacedRatio, suspectSeconds
  };
}

function parseCaptionBand(value) {
  const match = value && String(value).match(new RegExp(`^(${NUM})-(${NUM})$`));
  if (!match) throw new Error(CAPTION_USAGE);
  const min = Number(match[1]), max = Number(match[2]);
  if (!(Number.isFinite(min) && Number.isFinite(max) && min >= 0 && min < max && max <= 1)) {
    throw new Error(CAPTION_USAGE);
  }
  return { min, max };
}

// Distinct ASS caption texts shorter than three words are unreadable fragments.
function captionFragments(dir) {
  const file = path.join(dir, 'captions.ass');
  if (!fs.existsSync(file)) {
    return { status: 'SKIP', detail: 'captions.ass not found next to the video', data: null };
  }
  const texts = new Set();
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.startsWith('Dialogue:')) continue;
    const fields = line.split(',');
    if (fields.length < 10) continue;
    const text = fields.slice(9).join(',').replace(/\\[Nnh]/g, ' ')
      .replace(/\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
    if (text) texts.add(text);
  }
  const short = [...texts].filter(t =>
    t.split(' ').filter(word => /[\p{L}\p{N}]/u.test(word)).length < C.CAPTION_MIN_WORDS);
  const ratio = texts.size ? short.length / texts.size : 0;
  const bad = ratio > C.CAPTION_MAX_FRAGMENT_RATIO;
  return {
    status: bad ? 'FAIL' : 'PASS',
    detail: `${short.length} of ${texts.size} distinct captions have fewer than ` +
      `${C.CAPTION_MIN_WORDS} words (${(100 * ratio).toFixed(1)}%)` +
      (bad ? `؛ وسّع النصوص القصيرة إلى ${C.CAPTION_MIN_WORDS} كلمات ظاهرة على الأقل.` : ''),
    data: { total: texts.size, fragments: short.length, ratio }
  };
}

function parseArgs(args) {
  let file, jsonPath, band, profile;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      if (jsonPath !== undefined || !args[i + 1]) throw new Error(USAGE);
      if (args[i + 1] === '--profile') throw new Error(PROFILE_USAGE);
      jsonPath = args[++i];
    } else if (arg === '--profile') {
      if (profile !== undefined) throw new Error(PROFILE_USAGE);
      profile = args[++i];
      profileLimits(profile);
    } else if (arg === '--caption-band') {
      if (band !== undefined) throw new Error(CAPTION_USAGE);
      band = parseCaptionBand(args[++i]);
    } else if (!arg || arg.startsWith('--') || file !== undefined) {
      throw new Error(USAGE);
    } else {
      file = arg;
    }
  }
  if (!file) throw new Error(USAGE);
  const parsed = { file, jsonPath, band };
  return profile === undefined ? parsed : { ...parsed, profile };
}

// Match changing foreground edges symmetrically; stationary rails/diagrams do not vote.
// Horizontal subpixel shifts are in analysis pixels; excluded bands are normalized.
function stripShift(a, b, width, height, y0, y1, expected = 0, excluded = []) {
  const lo = Math.max(0, y0), hi = Math.min(height, y1);
  const background = image => {
    const values = [], stride = Math.max(1, Math.floor((hi - lo) * width / 64));
    for (let p = lo * width; p < hi * width; p += stride) values.push(image[p]);
    return median(values);
  };
  const baseA = background(a), baseB = background(b);
  const energy = (image, p) => Math.max(
    Math.abs(image[p] - image[p - 1]), Math.abs(image[p] - image[p + 1]),
    Math.abs(image[p] - image[p - width]), Math.abs(image[p] - image[p + width]));
  const collect = (image, other, base, otherBase) => {
    const points = [];
    for (let y = Math.max(1, lo); y < Math.min(height - 1, hi); y++) {
      if (bandContains(y, height, excluded)) continue;
      for (let x = 1; x < width - 1; x++) {
        const p = y * width + x;
        if (Math.abs(image[p] - other[p]) >= C.LOOP_CHANGE_LUMA &&
            Math.abs(image[p] - base) >= Math.abs(other[p] - otherBase) + 2 &&
            energy(image, p) >= 6) points.push(p);
      }
    }
    const count = Math.min(96, points.length);
    return Array.from({ length: count }, (_, i) =>
      points[Math.floor(i * points.length / count)]);
  };
  const source = collect(a, b, baseA, baseB), target = collect(b, a, baseB, baseA);
  if (source.length < 6 || target.length < 6) return null;
  const score = dx => {
    let sum = 0, count = 0;
    for (const [points, first, second, sign] of [
      [source, a, b, 1], [target, b, a, -1]
    ]) {
      for (const p of points) {
        const value = grayAt(second, width, height,
          p % width + sign * dx, Math.floor(p / width));
        if (!Number.isFinite(value)) continue;
        sum += Math.abs(first[p] - value);
        count++;
      }
    }
    return count >= (source.length + target.length) * 0.9 ? sum / count : Infinity;
  };
  const zero = score(0);
  let best = { dx: 0, error: zero };
  const consider = dx => {
    const error = score(dx);
    if (error < best.error - 0.02 ||
        (Math.abs(error - best.error) <= 0.02 &&
          Math.abs(dx - expected) < Math.abs(best.dx - expected))) best = { dx, error };
  };
  const refine = () => {
    const centre = best.dx;
    for (let d = -0.75; d <= 0.75; d += 0.25) consider(centre + d);
  };
  const good = () => best.error <= C.LOOP_MAX_ERROR &&
    best.error < zero * 0.55 && zero - best.error >= 1;
  const radius = Math.floor(width * 0.85);
  for (let dx = -Math.min(4, radius); dx <= Math.min(4, radius); dx++) consider(dx);
  refine();
  if (!good()) {
    for (let dx = -radius; dx <= radius; dx++) consider(dx);
    refine();
  }
  return good() && Math.abs(best.dx) >= 0.125 ? best : null;
}

// Gray frames at 8 fps. Overlapping horizontal strips retain small local resets.
// A local return followed by the prior forward velocity can override a cut candidate.
function loopReset(frames, sceneCuts, duration, sourceWidth = C.WIDTH) {
  validateFrames(frames, C.LOOP_WIDTH, C.LOOP_HEIGHT, duration, C.ANALYSIS_FPS);
  if (!Array.isArray(sceneCuts) || sceneCuts.some((t, i) =>
    !Number.isFinite(t) || t <= 0 || t >= duration ||
    (i > 0 && t <= sceneCuts[i - 1]))) {
    throw new TypeError('Invalid scene cuts');
  }
  const stripHeight = Math.ceil(C.LOOP_HEIGHT / C.LOOP_STRIPS);
  const strips = [];
  for (let y = 0; y < C.LOOP_HEIGHT; y += Math.max(1, Math.floor(stripHeight / 2))) {
    strips.push({ y0: y, y1: Math.min(C.LOOP_HEIGHT, y + stripHeight), forward: [] });
  }
  const scale = analysisPixelScale(sourceWidth, C.LOOP_WIDTH);
  const scenes = [{ start: 0, end: duration, timestamps: [] }], timestamps = [];
  let nextCut = 0;
  for (let i = 1; i < frames.length; i++) {
    const t = frames[i][0];
    let cut = false;
    while (nextCut < sceneCuts.length && sceneCuts[nextCut] <= t + C.TIME_EPS) {
      cut = true; nextCut++;
    }
    const excluded = [...(frames[i - 1][2] ?? []), ...(frames[i][2] ?? [])];
    const results = strips.map(strip => {
      const velocity = median(strip.forward);
      const match = stripShift(frames[i - 1][1], frames[i][1],
        C.LOOP_WIDTH, C.LOOP_HEIGHT, strip.y0, strip.y1,
        Number.isFinite(velocity) ? velocity / scale : 0, excluded);
      let reset = !!match && match.dx * scale < -C.LOOP_BACKTRACK_PIXELS &&
        strip.forward.length >= C.LOOP_STEADY_STEPS;
      if (reset && cut) {
        const after = i + 1 < frames.length ? stripShift(frames[i][1], frames[i + 1][1],
          C.LOOP_WIDTH, C.LOOP_HEIGHT, strip.y0, strip.y1, velocity / scale,
          [...(frames[i][2] ?? []), ...(frames[i + 1][2] ?? [])]) : null;
        reset = !!after && after.dx * scale > C.LOOP_MIN_FORWARD_PIXELS &&
          Math.abs(after.dx * scale - velocity) <= Math.max(3, velocity * 0.5);
      }
      return { match, reset };
    });
    if (results.some(x => x.reset)) {
      timestamps.push(t);
      scenes[scenes.length - 1].timestamps.push(t);
    } else if (cut) {
      scenes[scenes.length - 1].end = t;
      scenes.push({ start: t, end: duration, timestamps: [] });
    }
    strips.forEach((strip, j) => {
      const { match, reset } = results[j];
      if (cut || reset || !match) { strip.forward = []; return; }
      const dx = match.dx * scale, previous = median(strip.forward);
      if (dx <= C.LOOP_MIN_FORWARD_PIXELS) { strip.forward = []; return; }
      strip.forward = Number.isFinite(previous) &&
        Math.abs(dx - previous) > Math.max(3, previous * 0.5) ?
        [dx] : [...strip.forward, dx].slice(-C.LOOP_STEADY_STEPS);
    });
  }
  return {
    warn: scenes.some(x => x.timestamps.length > C.LOOP_MAX_RESETS),
    timestamps, scenes, backtrackPixels: C.LOOP_BACKTRACK_PIXELS
  };
}

function captionMetrics(file, index, duration, silent, band) {
  const minimum = 'min(r(X,Y),min(g(X,Y),b(X,Y)))';
  const maximum = 'max(r(X,Y),max(g(X,Y),b(X,Y)))';
  const yellow = 'gte(r(X,Y),175)*gte(g(X,Y),150)*' +
    'lte(b(X,Y),0.7*min(r(X,Y),g(X,Y)))*lte(abs(r(X,Y)-g(X,Y)),90)';
  const white = `gte(${minimum},${C.CAPTION_BRIGHT_LUMA})*` +
    `lte(${maximum}-${minimum},45)`;
  const neighbor = (x, y) => `max(r(${x},${y}),max(g(${x},${y}),b(${x},${y})))`;
  const dark = `lt(min(min(${neighbor('X-2', 'Y')},${neighbor('X+2', 'Y')}),` +
    `min(${neighbor('X', 'Y-2')},${neighbor('X', 'Y+2')})),${C.CAPTION_DARK_LUMA})`;
  const filter = `format=gbrp,geq=r='${dark}*if(${yellow},255,if(${white},128,0))':` +
    'g=0:b=0,extractplanes=r';
  const frames = grayFrames(file, index, duration, C.ANALYSIS_FPS, filter);
  validateFrames(frames, C.ANALYSIS_WIDTH, C.ANALYSIS_HEIGHT, duration, C.ANALYSIS_FPS);
  const boxes = frames.map(([t, pixels]) => ({
    t, box: captionBox(pixels, C.ANALYSIS_WIDTH, C.ANALYSIS_HEIGHT)
  }));
  const samples = boxes.map(({ t, box }) => [t, box?.centre ?? 1, box ? 1 : 0]);
  return { ...captionBand(samples, silent, duration, band), boxes };
}
function captionExclusions(caption, start, end = start) {
  return (caption?.boxes ?? []).filter(x => x.box &&
    x.t >= start - C.TIME_EPS && x.t <= end + C.TIME_EPS)
    .map(({ box }) => [Math.max(0, box.top - 0.01), Math.min(1, box.bottom + 0.01)]);
}
function backdropMetrics(file, index, duration, caption, sourceWidth) {
  const frames = grayFrames(file, index, duration, C.DRIFT_FPS)
    .map(([t, pixels]) => [t, pixels, captionExclusions(caption, t, t + 1)]);
  return backdropDrift(frames, duration, sourceWidth);
}

function loopMetrics(file, index, duration, caption, sourceWidth) {
  const span = C.CAPTION_BOTTOM_START - C.TOP_END;
  const graph = `[0:${index}]setpts=PTS-STARTPTS,` +
    `fps=${C.ANALYSIS_FPS}:round=up:eof_action=pass,split=2[m][s];` +
    `[m]crop=iw:trunc(ih*${span}/2)*2:0:trunc(ih*${C.TOP_END}/2)*2,` +
    `scale=${C.LOOP_WIDTH}:${C.LOOP_HEIGHT}:flags=area,format=gray[mout];` +
    `[s]scale=${C.ANALYSIS_WIDTH}:${C.ANALYSIS_HEIGHT},` +
    // Always emit frame zero so a film without cuts still has a nonempty null output.
    `select='eq(n\\,0)+gt(scene\\,${C.LOOP_SCENE_SCORE})',showinfo@scene[sout]`;
  const r = execute('ffmpeg', [
    '-nostdin', '-hide_banner', '-nostats', '-v', 'info', '-i', file,
    '-filter_complex', graph,
    '-map', '[mout]', '-an', '-c:v', 'rawvideo', '-pix_fmt', 'gray',
    '-threads:v', '1', '-f', 'rawvideo', 'pipe:1',
    '-map', '[sout]', '-an', '-f', 'null', '-'
  ], null);
  const frames = rawFrames(r.stdout, C.LOOP_WIDTH, C.LOOP_HEIGHT, duration, C.ANALYSIS_FPS)
    .map(([t, pixels]) => [t, pixels, captionExclusions(caption, t)
      .map(([a, b]) => [
        Math.max(0, (a - C.TOP_END) / span), Math.min(1, (b - C.TOP_END) / span)
      ]).filter(([a, b]) => a < b)]);
  const cuts = [];
  for (const line of String(r.stderr).split(/\r?\n/)) {
    if (!/showinfo@scene\b/.test(line)) continue;
    const match = line.match(new RegExp(`pts_time:\\s*(${NUM})`));
    if (match) {
      const t = Number(match[1]);
      if (t > 0 && t < duration) cuts.push(t);
    }
  }
  return loopReset(frames, [...new Set(cuts)].sort((a, b) => a - b), duration, sourceWidth);
}

function replayAudioMetrics(samples) {
  const missing = { available: false, reason: 'عينات الصوت أو بيانات قنواته غير مكتملة.' };
  const channels = samples?.channels, sampleRate = samples?.sampleRate;
  if (!Number.isSafeInteger(channels) || channels < 1 ||
      !Number.isSafeInteger(sampleRate) || sampleRate < 1) return missing;
  const valid = xs => {
    if (!(Array.isArray(xs) || xs instanceof Float32Array) ||
        xs.length !== C.REPLAY_AUDIO_WINDOW * channels) return false;
    for (const value of xs) if (!Number.isFinite(value)) return false;
    return true;
  };
  if (!valid(samples.head) || !valid(samples.tail)) return missing;
  const measured = Array.from({ length: channels }, (_, channel) => {
    const neighbors = [];
    let peak = 0;
    for (const window of [samples.tail, samples.head]) {
      for (let i = channel; i < window.length; i += channels) {
        peak = Math.max(peak, Math.abs(window[i]));
        if (i >= channels) neighbors.push(Math.abs(window[i] - window[i - channels]));
      }
    }
    neighbors.sort((a, b) => a - b);
    const firstSample = samples.head[channel];
    const lastSample = samples.tail[samples.tail.length - channels + channel];
    const boundaryDifference = Math.abs(firstSample - lastSample);
    const neighborP95 = neighbors[Math.ceil(neighbors.length * 0.95) - 1];
    const comparisonRatio = boundaryDifference / Math.max(neighborP95, C.REPLAY_AUDIO_FLOOR);
    return {
      channel, firstSample, lastSample, boundaryDifference,
      neighborMedian: median(neighbors), neighborP95,
      neighborMaximum: neighbors.at(-1), comparisonRatio,
      quiet: peak <= C.REPLAY_AUDIO_FLOOR,
      suspicious: comparisonRatio > C.REPLAY_AUDIO_RATIO
    };
  });
  return {
    available: true, sampleRate, channelCount: channels,
    decodedSampleFrames: samples.decodedSampleFrames ?? null,
    headSampleFrames: samples.head.length / channels,
    tailSampleFrames: samples.tail.length / channels,
    units: 'decoded linear sample amplitude; per channel',
    channels: measured, quiet: measured.every(x => x.quiet),
    suspicious: measured.some(x => x.suspicious)
  };
}

function replayBoundary({ head, tail, width, height, excluded = null, audio = null } = {}) {
  const missing = reason => ({ available: false, reason });
  let fullFrame = missing('إطارات البداية أو النهاية غير مكتملة.');
  let outsideCaptions = missing('إطارات البداية أو النهاية غير مكتملة.');
  let motion = missing('دليل الحركة الأفقية غير مكتمل.');
  const validWindow = frames => {
    if (!Array.isArray(frames) || frames.length !== C.REPLAY_FRAMES) return false;
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i], pixels = frame?.[1];
      if (!Array.isArray(frame) || frame.length !== 2 ||
          !Number.isFinite(frame[0]) || frame[0] < 0 ||
          (i > 0 && frame[0] <= frames[i - 1][0]) ||
          !(Array.isArray(pixels) || pixels instanceof Uint8Array) ||
          pixels.length !== width * height) return false;
      if (Array.isArray(pixels)) {
        for (const value of pixels) {
          if (!Number.isFinite(value) || value < 0 || value > 255) return false;
        }
      }
    }
    return true;
  };
  const validBands = Array.isArray(excluded) && Array.from(excluded).every(b =>
    Array.isArray(b) && b.length === 2 &&
    Number.isFinite(b[0]) && Number.isFinite(b[1]) &&
    b[0] >= 0 && b[1] <= 1 && b[0] < b[1]);
  if (Number.isSafeInteger(width) && width > 2 &&
      Number.isSafeInteger(height) && height > 2 &&
      validWindow(head) && validWindow(tail) &&
      Math.abs(head[0][0]) <= C.TIME_EPS && tail[0][0] > head.at(-1)[0]) {
    const compare = bands => {
      const rows = Array.from({ length: height }, (_, y) => y)
        .filter(y => !bandContains(y, height, bands));
      if (!rows.length) return missing('لا توجد بكسلات خارج النطاقات المستبعدة.');
      const difference = (a, b) => {
        let sum = 0;
        for (const y of rows) {
          for (let x = 0; x < width; x++) {
            const p = y * width + x;
            sum += Math.abs(a[p] - b[p]);
          }
        }
        return sum / (rows.length * width);
      };
      const adjacent = frames => frames.slice(1)
        .map((frame, i) => difference(frames[i][1], frame[1]));
      const neighborDifferences = { tail: adjacent(tail), head: adjacent(head) };
      const neighborMedian = median([...neighborDifferences.tail, ...neighborDifferences.head]);
      const boundaryDifference = difference(tail.at(-1)[1], head[0][1]);
      const comparisonRatio = boundaryDifference / Math.max(neighborMedian, C.REPLAY_LUMA_FLOOR);
      return {
        available: true, boundaryDifference, neighborDifferences, neighborMedian,
        comparisonRatio, includedPixels: rows.length * width,
        excludedBands: bands.map(b => [...b]),
        units: 'mean absolute grayscale difference (0..255)',
        suspicious: comparisonRatio > C.REPLAY_VISUAL_RATIO
      };
    };
    fullFrame = compare([]);
    outsideCaptions = validBands ? compare(excluded) :
      missing('نطاقات استبعاد الترجمة مفقودة أو غير صالحة.');
    if (outsideCaptions.available) {
      const strips = [];
      const stripHeight = Math.ceil(height / C.LOOP_STRIPS);
      for (let y = 0; y < height; y += stripHeight) {
        const end = Math.min(height, y + stripHeight);
        const track = frames => frames.slice(1).map((frame, i) => {
          const match = stripShift(frames[i][1], frame[1], width, height, y, end, 0, excluded);
          const seconds = frame[0] - frames[i][0];
          return match ? { ...match, seconds, pixelsPerSecond: match.dx / seconds } : null;
        });
        const incoming = track(tail), outgoing = track(head);
        const a = incoming.filter(Boolean), b = outgoing.filter(Boolean);
        const available = a.length >= 2 && b.length >= 2;
        const incomingVelocity = available ? median(a.map(x => x.pixelsPerSecond)) : null;
        const outgoingVelocity = available ? median(b.map(x => x.pixelsPerSecond)) : null;
        const magnitude = available ?
          (Math.abs(incomingVelocity) + Math.abs(outgoingVelocity)) / 2 : 0;
        const comparisonRatio = magnitude > 0 ?
          Math.abs(outgoingVelocity - incomingVelocity) / magnitude : null;
        strips.push({
          top: y / height, bottom: end / height,
          available: available && comparisonRatio !== null,
          incoming, outgoing, incomingVelocity, outgoingVelocity, comparisonRatio,
          suspicious: comparisonRatio !== null && comparisonRatio > C.REPLAY_MOTION_RATIO
        });
      }
      motion = {
        available: strips.some(x => x.available),
        method: 'horizontal foreground-strip registration; native timestamp intervals',
        units: 'analysis pixels per second; relative velocity difference',
        strips, suspicious: strips.some(x => x.suspicious)
      };
      if (!motion.available) motion.reason = 'لم تتوفر مطابقات أفقية كافية؛ السكون ليس دليلاً على الاستمرارية.';
    }
  }
  const audioCheck = replayAudioMetrics(audio);
  const evidence = [fullFrame, outsideCaptions, motion, audioCheck];
  const complete = evidence.every(x => x.available);
  const suspicious = evidence.some(x => x.suspicious === true);
  const describe = x => x.available ?
    `${x.boundaryDifference.toFixed(3)} (وسيط الجوار ${x.neighborMedian.toFixed(3)})` : 'غير مكتمل';
  const audioText = audioCheck.available ?
    Math.max(...audioCheck.channels.map(x => x.boundaryDifference)).toFixed(6) : 'غير مكتمل';
  return {
    status: suspicious || !complete ? 'WARN' : 'INFO',
    detail: `فرق الحد: كامل ${describe(fullFrame)}، خارج نطاق الترجمة التقديري ${describe(outsideCaptions)}؛ ` +
      `دليل الحركة الأفقي ${motion.available ? 'متاح لشرائط محدودة' : 'غير مكتمل'}؛ فرق عينات الصوت ${audioText}؛ ` +
      (suspicious ? 'حد مشتبه يحتاج مراجعة المالك؛ ' : '') +
      (!complete ? 'القياسات غير مكتملة؛ ' : '') +
      'الحدود ESTIMATE؛ لا يثبت الفحص سلاسة الإعادة أو صحة الفيزياء.',
    data: {
      complete, suspicious, thresholdLabel: 'ESTIMATE',
      fullFrame, outsideCaptions, motion, audio: audioCheck
    }
  };
}

// Count decoded frames, then select native endpoints without seeking, fps
// conversion, padding or dependence on the authored/container duration.
function replayMetrics(file, video, audio, caption, band, decode = execute) {
  let windows = {}, audioSamples = null, decodedVideo = null;
  const decodeErrors = {};
  try {
    if (!Number.isInteger(video?.index) || video.index < 0) {
      throw new Error('مسار الفيديو غير صالح.');
    }
    const probe = JSON.parse(decode('ffprobe', [
      '-v', 'error', '-count_frames', '-select_streams', String(video.index),
      '-show_entries', 'stream=nb_read_frames', '-of', 'json', file
    ], 'utf8').stdout);
    const count = Number(probe.streams?.[0]?.nb_read_frames);
    const n = C.REPLAY_FRAMES, size = C.ANALYSIS_WIDTH * C.ANALYSIS_HEIGHT;
    if (probe.streams?.length !== 1 || !Number.isSafeInteger(count) || count < 2 * n) {
      throw new Error('عدد الإطارات المفكوكة غير مكتمل.');
    }
    const filter = `setpts=PTS-STARTPTS,select='lt(n\\,${n})+gte(n\\,${count - n})',` +
      `scale=${C.ANALYSIS_WIDTH}:${C.ANALYSIS_HEIGHT}:flags=area,format=gray,showinfo@replay`;
    const result = decode('ffmpeg', [
      '-nostdin', '-hide_banner', '-nostats', '-v', 'info', '-i', file,
      '-map', `0:${video.index}`, '-an', '-vf', filter, '-fps_mode', 'passthrough',
      '-c:v', 'rawvideo', '-pix_fmt', 'gray', '-threads:v', '1', '-f', 'rawvideo', 'pipe:1'
    ], null);
    const times = [];
    for (const line of String(result.stderr).split(/\r?\n/)) {
      if (!/showinfo@replay\b/.test(line)) continue;
      const match = line.match(new RegExp(`\\bn:\\s*(\\d+).*?\\bpts_time:\\s*(${NUM})`));
      if (!match) continue;
      if (Number(match[1]) !== times.length) throw new Error('ترتيب الإطارات المفكوكة غير مكتمل.');
      times.push(Number(match[2]));
    }
    if (!Buffer.isBuffer(result.stdout) || result.stdout.length !== 2 * n * size ||
        times.length !== 2 * n || Math.abs(times[0]) > C.TIME_EPS ||
        times.some((t, i) => !Number.isFinite(t) || t < 0 ||
          (i > 0 && t <= times[i - 1]))) {
      throw new Error('نوافذ إطارات البداية والنهاية أو توقيتها غير مكتملة.');
    }
    const frames = times.map((t, i) => [t, result.stdout.subarray(i * size, (i + 1) * size)]);
    windows = { head: frames.slice(0, n), tail: frames.slice(n) };
    decodedVideo = {
      frameCount: count, windowFrames: n,
      headTimes: times.slice(0, n), tailTimes: times.slice(n),
      width: C.ANALYSIS_WIDTH, height: C.ANALYSIS_HEIGHT
    };
  } catch (error) {
    decodeErrors.video = `تعذّر قياس إطارات الحد: ${String(error?.message ?? error).replace(/\s+/g, ' ')}`;
  }
  try {
    const channels = Number(audio?.channels), sampleRate = Number(audio?.sample_rate);
    if (!Number.isInteger(audio?.index) || audio.index < 0 ||
        !Number.isSafeInteger(channels) || channels < 1 ||
        !Number.isSafeInteger(sampleRate) || sampleRate < 1) {
      throw new Error('مسار الصوت أو بيانات العينات غير مكتملة.');
    }
    // Preserve decoded channel layout and sample rate; no downmix or normalization.
    const result = decode('ffmpeg', [
      '-nostdin', '-hide_banner', '-nostats', '-v', 'error', '-i', file,
      '-map', `0:${audio.index}`, '-vn', '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'
    ], null);
    const bytes = result.stdout, length = C.REPLAY_AUDIO_WINDOW * channels;
    if (!Buffer.isBuffer(bytes) || bytes.length % (4 * channels) !== 0 ||
        bytes.length < 2 * length * 4) throw new Error('عينات بداية الصوت ونهايته غير مكتملة.');
    const read = start => Float32Array.from({ length }, (_, i) => bytes.readFloatLE(start + i * 4));
    audioSamples = {
      channels, sampleRate, decodedSampleFrames: bytes.length / (4 * channels),
      head: read(0), tail: read(bytes.length - length * 4)
    };
  } catch (error) {
    decodeErrors.audio = `تعذّر قياس عينات الحد: ${String(error?.message ?? error).replace(/\s+/g, ' ')}`;
  }
  const excluded = [band ? [band.min, band.max] : [C.CAPTION_BOTTOM_START, 1]];
  for (const [t] of [...(windows.head ?? []), ...(windows.tail ?? [])]) {
    excluded.push(...captionExclusions(caption, t - 1 / C.ANALYSIS_FPS, t + 1 / C.ANALYSIS_FPS));
  }
  const check = replayBoundary({
    ...windows, width: C.ANALYSIS_WIDTH, height: C.ANALYSIS_HEIGHT,
    excluded, audio: audioSamples
  });
  check.data.decodedVideo = decodedVideo;
  check.data.captionMask = 'ESTIMATE: declared/default safe band plus detected caption bands';
  check.data.decodeErrors = decodeErrors;
  return check;
}

function finishReport() {
  report.pass = report.failures.length === 0;
  report.exitCode = report.pass ? 0 : 2;
  if (jsonPath) require('./lib/film-media-checks').writeJsonAtomic(jsonPath, report);
  printReport();
  process.exitCode = report.exitCode;
}

function printReport() {
  console.log('Check           Result  Details');
  for (const x of report.checks) {
    console.log(`${x.name.padEnd(15)} ${x.status.padEnd(7)} ${x.detail}`);
  }
  for (const w of report.warnings) console.log(`WARNING: ${w}`);
  console.log(report.failures.length ? `GATE FAIL: ${report.failures.join('; ')}` : 'GATE PASS');
}
module.exports = {
  backdropDrift, captionBand, loopReset, rigidRegions, captionBox, stripShift,
  abruptVerdict, abruptAllowed, motionBins, parseArgs, parseCaptionBand,
  captionFragments, intervals, rational, audioMetrics, quietHoldMetrics,
  acceptsResolution, inspectGateProbe, replayBoundary, replayMetrics,
  resolutionProfiles: C.RESOLUTION_PROFILES, thresholds: C
};

function main() {
try {
  const { file: input, jsonPath: jsonOut, band, profile = 'short' } =
    parseArgs(process.argv.slice(2));
  const file = path.resolve(input);
  const durationLimits = profileLimits(profile);
  report.file = file;
  report.captionBand = band;
  report.profile = profile;
  report.durationLimits = durationLimits;
  if (jsonOut) {
    jsonPath = path.resolve(jsonOut);
    if (jsonPath.toLowerCase() === file.toLowerCase()) throw new Error('JSON output equals input');
    if (fs.existsSync(jsonPath)) throw new Error('JSON output already exists; choose a new path');
  }
  const probe = JSON.parse(run('ffprobe', ['-v', 'error', '-show_format',
    '-show_streams', '-of', 'json', file]).stdout);
  report.metadata = probe;
  const { video, audio, duration, fps, problems: probeProblems } = inspectGateProbe(probe, profile);
  const streamDuration = Number(video?.duration);
  const pictureDuration = Number.isFinite(streamDuration) && streamDuration > 0
    ? streamDuration : duration;
  probeProblems.forEach(fail);
  report.duration = duration;
  report.pictureDuration = pictureDuration;
  report.profileResult = supportsDuration(duration, durationLimits) ? 'supported' : 'unsupported-profile';
  add('Probe', probeProblems.length ? 'FAIL' : 'PASS',
    `${video?.width || '?'}x${video?.height || '?'}, ${duration.toFixed(2)}s, ` +
    `${Number.isFinite(fps) ? fps.toFixed(2) : '?'} fps, audio ${audio ? 'yes' : 'no'}؛ ` +
    `نهاية تحليل الصورة ${pictureDuration.toFixed(2)} ث`,
    {
      streamIndex: video?.index ?? null,
      width: video?.width ?? null, height: video?.height ?? null,
      duration, pictureDuration, fps: Number.isFinite(fps) ? fps : null,
      hasAudio: Boolean(audio), acceptedProfiles: C.RESOLUTION_PROFILES,
      analysisWidth: C.ANALYSIS_WIDTH, analysisHeight: C.ANALYSIS_HEIGHT,
      pixelsPerAnalysisPixel: video ? video.width / C.ANALYSIS_WIDTH : null,
      loopAnalysisWidth: C.LOOP_WIDTH, loopAnalysisHeight: C.LOOP_HEIGHT,
      pixelsPerLoopAnalysisPixelX: video ? video.width / C.LOOP_WIDTH : null,
      pixelDistanceUnits: 'original-video pixels'
    });
  // A profile mismatch still permits diagnostics within the shared decoding limit.
  if (Math.max(duration, pictureDuration) > DURATION_PROFILES.film.max) {
    fail(`هذه المدة غير مدعومة. الحد الأعلى للفحص ${DURATION_PROFILES.film.max} ثانية.`);
    return finishReport();
  }
  if (!video) throw new Error('No usable video stream to analyze');

  const motionRun = ff(file, ['-map', `0:${video.index}`, '-an', '-vf',
    `setpts=PTS-STARTPTS,fps=${C.ANALYSIS_FPS},scale=${C.ANALYSIS_WIDTH}:${C.ANALYSIS_HEIGHT},` +
    'format=yuv420p,signalstats,metadata=mode=print:file=-', '-f', 'null', '-']);
  const samples = metadata(motionRun.stdout).filter(x => x.t > 0 && x.t < pictureDuration);
  if (!samples.length) throw new Error('No motion metrics parsed');
  const bins = motionBins(samples, pictureDuration);
  const staticRanges = [];
  for (const b of bins) {
    b.mean = b.values.reduce((a, v) => a + v, 0) / b.values.length;
    b.static = b.mean < C.STATIC_THRESHOLD;
    delete b.values;
    if (!b.static) continue;
    const last = staticRanges[staticRanges.length - 1];
    if (last && Math.abs(last.end - b.start) < C.TIME_EPS) last.end = b.end;
    else staticRanges.push({ start: b.start, end: b.end });
  }
  const staticRatio = bins.filter(b => b.static).length / bins.length;
  const motionBad = staticRatio > C.MAX_STATIC_RATIO ||
    staticRanges.some(x => x.end - x.start > C.MAX_STATIC_STRETCH + C.TIME_EPS);
  if (motionBad) fail('excess static footage');
  add('Motion', motionBad ? 'FAIL' : 'PASS',
    `${(100 * staticRatio).toFixed(1)}% static seconds; stretches: ${rangesText(staticRanges)}`,
    { seconds: bins, staticRanges, staticRatio });

  try {
    const measurement = analyzeFile(file, {
      duration: pictureDuration, streamIndex: video.index, env: process.env
    });
    const warnings = freezeWarnings(measurement);
    warnings.forEach(warn);
    add('Freeze meter', warnings.length ? 'WARN' : 'PASS',
      formatMeasurement(measurement), { available: true, ...measurement });
  } catch (error) {
    const message = String(error?.message ?? error).replace(/\s+/g, ' ');
    const detail = `0.00–${pictureDuration.toFixed(2)} ث: قياس التجمّد غير متاح ` +
      `(freeze measurement unavailable): ${message}`;
    warn(detail);
    add('Freeze meter', 'WARN', detail, { available: false, error: message });
  }

  const base = median(samples.map(x => x.value));
  const spikes = samples.filter(x => x.value > C.JUMP_MULTIPLIER * base);
  const jumps = [];
  for (const x of spikes) {
    const last = jumps[jumps.length - 1];
    if (last && x.t - last.end <= C.JUMP_GROUP_GAP) last.end = x.t;
    else jumps.push({ start: x.t, end: x.t });
  }
  const jumpStatus = abruptVerdict(jumps.length, pictureDuration);
  const jumpAllowed = abruptAllowed(pictureDuration);
  if (jumpStatus === 'FAIL') fail(`more than ${jumpAllowed} abrupt jumps`);
  else if (jumps.length) warn(`${jumps.length} abrupt jump candidates`);
  add('Abrupt jumps', jumpStatus,
    `${jumps.length} events above 6x median YDIF (${base.toFixed(3)}); ` +
    `allowed ${jumpAllowed}; ${rangesText(jumps)}`, jumps);

  const visual = ff(file, ['-map', `0:${video.index}`, '-an', '-vf',
    `setpts=PTS-STARTPTS,freezedetect=n=${C.FREEZE_NOISE}:d=${C.FREEZE_MIN},` +
    `blackdetect=d=${C.BLACK_MIN}:pix_th=${C.BLACK_PIXEL_THRESHOLD}:pic_th=${C.BLACK_PICTURE_RATIO}`,
    '-f', 'null', '-']).stderr;
  const freezes = intervals(visual, 'freeze', pictureDuration);
  const blacks = intervals(visual, 'black', pictureDuration);
  const visualBad = freezes.some(x => x.end - x.start > C.MAX_FREEZE + C.TIME_EPS) ||
    blacks.some(x => x.end - x.start > C.MAX_BLACK + C.TIME_EPS);
  if (visualBad) fail('long freeze or black stretch');
  add('Freeze / black', visualBad ? 'FAIL' : 'PASS',
    `freeze: ${rangesText(freezes)}; black: ${rangesText(blacks)}`, { freezes, blacks });

  let silent = [];
  if (audio) {
    const audioLog = ff(file, ['-map', `0:${audio.index}`, '-vn', '-af',
      `asetpts=PTS-STARTPTS,silencedetect=noise=${C.SILENCE_NOISE}:d=${C.SILENCE_MIN},` +
      'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-']).stderr;
    const check = audioMetrics(audioLog, duration);
    silent = check.data.silent;
    check.failures.forEach(fail);
    check.warnings.forEach(warn);
    add('Audio', check.status, check.detail, check.data);
  }

  const crop = (start, end) => `crop=iw:trunc(ih*${end - start}/2)*2:0:trunc(ih*${start}/2)*2`;
  const graph = `[0:${video.index}]setpts=PTS-STARTPTS,fps=1,format=yuv420p,split=2[b][t];` +
    `[b]${crop(C.BOTTOM_START, 1)},showinfo@bottom[bout];` +
    `[t]${crop(0, C.TOP_END)},showinfo@top[tout]`;
  const captionLog = ff(file, ['-filter_complex', graph, '-map', '[bout]',
    '-map', '[tout]', '-an', '-f', 'null', '-']).stderr;
  const bands = { bottom: [], top: [] };
  for (const line of captionLog.split(/\r?\n/)) {
    const name = line.match(/showinfo@(bottom|top)\b/);
    const t = line.match(new RegExp(`pts_time:\\s*(${NUM})`));
    const mean = line.match(new RegExp(`mean:\\s*\\[\\s*(${NUM})`));
    const sd = line.match(new RegExp(`stdev:\\s*\\[\\s*(${NUM})`));
    if (name && t && mean && sd && Number(t[1]) >= 0 &&
        Number(t[1]) < pictureDuration) bands[name[1]].push({
      t: Number(t[1]), mean: Number(mean[1]), variance: Number(sd[1]) ** 2
    });
  }
  if (Object.values(bands).some(a => !a.length)) {
    throw new Error('Cannot parse caption-band metrics');
  }
  const pictureSilent = silent
    .map(x => [x.start, Math.min(x.end, pictureDuration)])
    .filter(([start, end]) => start < end);
  const caption = captionMetrics(file, video.index, pictureDuration,
    audio ? pictureSilent : [[0, pictureDuration]], band);
  const bandText = band ? `${band.min}-${band.max}` : null;
  if (caption.bad) fail(band
    ? `captions outside caption band ${bandText} during more than 30% of speech`
    : 'captions above bottom 20% during more than 30% of speech');
  add('Caption proxy', caption.bad ? 'FAIL' : audio ? 'PASS' : 'INFO',
    `${(100 * caption.misplacedRatio).toFixed(1)}% of ${caption.speechSeconds.toFixed(2)} ` +
    `speech seconds have a measured caption centre ${band
      ? `outside caption band ${bandText}`
      : 'above 80% height'}; ` +
    `text detected during ${caption.detectedSpeechSeconds.toFixed(2)} speech seconds; ` +
    `median luma variance: bottom ${median(bands.bottom.map(x => x.variance)).toFixed(1)}, ` +
    `top ${median(bands.top.map(x => x.variance)).toFixed(1)}`,
    { bands, ...caption });
  const captionDir = path.dirname(path.resolve(file));
  const captionPath = path.join(captionDir, 'captions.ass');
  let captions;
  try {
    captions = fs.readFileSync(captionPath, 'utf8');
  } catch (error) {
    captions = error.code === 'ENOENT' ? undefined : null;
  }
  const readingTime = measureCaptionDwell({ captions, captionPath, pictureDuration });
  readingTime.warnings.forEach(warn);
  add('Caption reading time', readingTime.status, readingTime.detail, readingTime.data);
  // Report the advisory before the existing fragment check can throw.
  const fragments = captionFragments(captionDir);
  if (fragments.status === 'FAIL') {
    fail(`more than ${Math.round(100 * C.CAPTION_MAX_FRAGMENT_RATIO)}% of captions have ` +
      `fewer than ${C.CAPTION_MIN_WORDS} words`);
  }
  add('Caption fragments', fragments.status, fragments.detail, fragments.data);
  const mechRun = ff(file, ['-map', `0:${video.index}`, '-an', '-vf',
    `${crop(C.TOP_END, C.BOTTOM_START)},setpts=PTS-STARTPTS,fps=${1 / C.MOTION_WINDOW},` +
    'format=yuv420p,signalstats,metadata=mode=print:file=-', '-f', 'null', '-']);
  const mechSamples = metadata(mechRun.stdout).filter(x => x.t >= 0 && x.t < pictureDuration);
  if (!mechSamples.length) throw new Error('No mechanism motion metrics parsed');
  const mWindows = [];
  for (const s of mechSamples) {
    const i = Math.floor(s.t / C.MOTION_WINDOW + C.TIME_EPS);
    const last = mWindows[mWindows.length - 1];
    if (last && last.index === i) last.values.push(s.value);
    else mWindows.push({ index: i, values: [s.value] });
  }
  for (const w of mWindows) {
    w.mean = w.values.reduce((a, v) => a + v, 0) / w.values.length;
    w.active = w.mean > C.ACTIVE_YDIF;
    delete w.values;
  }
  const activeRatio = mWindows.filter(w => w.active).length / mWindows.length;
  const inactive = [];
  for (const w of mWindows) {
    if (w.active) continue;
    const start = w.index * C.MOTION_WINDOW;
    const end = Math.min((w.index + 1) * C.MOTION_WINDOW, pictureDuration);
    const last = inactive[inactive.length - 1];
    if (last && Math.abs(last.end - start) < C.TIME_EPS) last.end = end;
    else inactive.push({ start, end });
  }
  const mechBad = activeRatio < C.MIN_ACTIVE_RATIO ||
    inactive.some(x => x.end - x.start > C.MAX_INACTIVE_STRETCH + C.TIME_EPS);
  if (mechBad) fail('insufficient mechanism motion outside captions');
  add('Mechanism motion', mechBad ? 'FAIL' : 'PASS',
    `${(100 * activeRatio).toFixed(1)}% active windows; inactive stretches: ${rangesText(inactive)}`,
    { windows: mWindows, inactive, activeRatio });

  const drift = backdropMetrics(file, video.index, pictureDuration, caption, video.width);
  if (drift.warn) warn(`backdrop drift for more than 3s: ${rangesText(drift.ranges)}`);
  add('Backdrop drift', drift.warn ? 'WARN' : 'PASS',
    `rigid flat-region drift below 10px/s outside captions: ${rangesText(drift.ranges)}`, drift);

  const resets = loopMetrics(file, video.index, pictureDuration, caption, video.width);
  const resetScenes = resets.scenes.filter(x => x.timestamps.length > C.LOOP_MAX_RESETS);
  const resetTimes = resets.timestamps.map(t => `${t.toFixed(2)}s`).join(', ') || 'none';
  if (resets.warn) warn(`more than 2 loop resets per scene: ` +
    resetScenes.map(x => `${x.start.toFixed(2)}–${x.end.toFixed(2)}s ` +
      `[${x.timestamps.map(t => `${t.toFixed(2)}s`).join(', ')}]`).join('; '));
  add('Loop reset', resets.warn ? 'WARN' : 'PASS',
    `${resets.timestamps.length} reset candidates; ${resetScenes.length} scenes above 2; ` +
    `timestamps: ${resetTimes}`, resets);

  const quiet = quietHoldMetrics(resets.scenes, audio ? silent : null);
  quiet.warnings.forEach(warn);
  add('Quiet holds', quiet.status, quiet.detail, quiet.data);

  const replay = replayMetrics(file, video, audio, caption, band);
  if (replay.status === 'WARN') warn(`حد الإعادة: ${replay.detail}`);
  add('Replay boundary', replay.status, replay.detail, replay.data);

  finishReport();
} catch (error) {
  report.pass = false;
  report.exitCode = 1;
  report.toolError = error.message;
  add('Tool error', 'ERROR', error.message.replace(/\s+/g, ' '));
  fail('tool error; gate incomplete');
  if (jsonPath && !fs.existsSync(jsonPath)) {
    try {
      require('./lib/film-media-checks').writeJsonAtomic(jsonPath, report);
    } catch (writeError) {
      console.error(`تعذّر حفظ تقرير الفحص: ${writeError.message}`);
    }
  }
  printReport();
  process.exitCode = 1;
}
}

if (require.main === module) main();
