'use strict';
// No filesystem, process launcher, publication, or persistent state.
// ctx.input: trusted { file, duration, streamIndex, frameCount } for the selected
// video stream. Duration excludes any audio/container tail. frameCount must be
// independently known, not copied from the decode being checked.
// ctx.runFfmpeg(args, spawnOptions): confined runner using its trusted executable.
// Optional ctx.renderTimestamps(rgbCopy, layout) must reproduce the built-in
// numeric labels. Its output is verified; otherwise plain images are returned.
// Returned PNG buffers are private artifacts; publishing callers must commit
// them atomically. Importing this module never runs a tool.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { C, measureFrames, summarizeReadings } = require('../freeze-meter');
const { parseFrameRecords, sceneCuts } = require('../mf-page-qc');

const W = C.WIDTH, H = C.HEIGHT, SIZE = W * H;
const RGB_SIZE = SIZE * 3, LABEL_HEIGHT = 20;
const SHEET_WIDTH = W * 3, SHEET_HEIGHT = (H + LABEL_HEIGHT) * 2;
const MAX_COVERAGE_TILES = 512, MAX_EVENT_STRIPS = 12;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const relativeTime = (time, origin) => Number((time - origin).toFixed(9));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function configuration(ctx, options) {
  if (!object(ctx) || typeof ctx.runFfmpeg !== 'function' || !object(ctx.input) ||
      !object(options) || (ctx.renderTimestamps !== undefined &&
      typeof ctx.renderTimestamps !== 'function')) {
    throw new TypeError('سياق المشاهدة أو الخيارات غير صالح');
  }
  if (Object.keys(options).some(key =>
    !['fps', 'captionMasks', 'maxEventStrips'].includes(key))) {
    throw new TypeError('خيار مشاهدة غير معروف');
  }
  const input = { ...ctx.input };
  if (typeof input.file !== 'string' || input.file.includes('\0')) {
    throw new TypeError('مسار الفيديو غير صالح');
  }
  input.file = input.file.replace(/\\/g, '/');
  if (!/^(?:[A-Za-z]:\/|\/(?!\/))/.test(input.file) ||
      !Number.isFinite(input.duration) || input.duration <= 0 ||
      !Number.isSafeInteger(input.streamIndex) || input.streamIndex < 0 ||
      !Number.isSafeInteger(input.frameCount) || input.frameCount < 1 ||
      input.frameCount > 100000) {
    throw new TypeError('بيانات الفيديو غير صالحة');
  }
  const grayCount = Math.ceil(input.duration * C.FPS);
  if (!Number.isSafeInteger(grayCount) ||
      grayCount * SIZE + 65536 > C.METER_MAX_BUFFER) {
    throw new RangeError('الفيديو يتجاوز حد ذاكرة القياس');
  }
  const fps = options.fps ?? 2, maxEventStrips = options.maxEventStrips ?? 8;
  if (!Number.isFinite(fps) || fps <= 0 || fps > 10 ||
      !Number.isInteger(maxEventStrips) || maxEventStrips < 0 ||
      maxEventStrips > MAX_EVENT_STRIPS) {
    throw new TypeError('معدل الصور أو حد شرائط الأحداث غير صالح');
  }
  const fallback = options.captionMasks === undefined;
  const masks = fallback
    ? [{ x: 0, y: C.EXCLUDE_START, width: W, height: C.EXCLUDE_END - C.EXCLUDE_START }]
    : options.captionMasks;
  if (!Array.isArray(masks) || masks.length > 64) {
    throw new TypeError('أقنعة الترجمة غير صالحة');
  }
  const excluded = new Uint8Array(SIZE);
  const rectangles = masks.map(rect => {
    if (!object(rect) ||
        !['x', 'y', 'width', 'height'].every(key => Number.isInteger(rect[key])) ||
        rect.x < 0 || rect.y < 0 || rect.width < 1 || rect.height < 1 ||
        rect.x + rect.width > W || rect.y + rect.height > H) {
      throw new TypeError('قناع الترجمة خارج الصورة');
    }
    const copy = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    for (let y = copy.y; y < copy.y + copy.height; y++) {
      excluded.fill(1, y * W + copy.x, y * W + copy.x + copy.width);
    }
    return copy;
  });
  const retained = SIZE - excluded.reduce((sum, value) => sum + value, 0);
  if (!retained) throw new TypeError('قناع الترجمة يستبعد الصورة كاملة');
  return {
    input, grayCount, fps, maxEventStrips,
    times: coverageTimes(input.duration, fps), excluded, retained,
    mask: {
      provenance: fallback ? 'ESTIMATE' : 'known',
      width: W, height: H, rectangles
    }
  };
}

function coverageTimes(duration, fps) {
  const count = Math.ceil(duration * fps);
  if (!Number.isSafeInteger(count) || count > MAX_COVERAGE_TILES) {
    throw new RangeError('عدد صور التغطية يتجاوز الحد');
  }
  const times = Array.from({ length: count }, (_, i) => i / fps)
    .filter(time => time < duration);
  for (let start = 0; start < duration; start++) {
    const end = Math.min(start + 1, duration);
    if (!times.some(time => time >= start && time < end)) {
      times.push(start + (end - start) / 2);
    }
  }
  if (times.length > MAX_COVERAGE_TILES) {
    throw new RangeError('عدد صور التغطية يتجاوز الحد');
  }
  return times.sort((a, b) => a - b);
}

function inputArgs(input) {
  return [
    '-nostdin', '-hide_banner', '-nostats', '-v', 'error',
    '-copyts', '-xerror', '-max_error_rate', '0', '-err_detect', 'explode',
    '-protocol_whitelist', 'file', '-format_whitelist', 'mov',
    '-enable_drefs', '0', '-use_absolute_path', '0',
    '-f', 'mov', '-i', input.file,
    '-map', `0:${input.streamIndex}`, '-an', '-sn', '-dn'
  ];
}

async function run(ctx, input, outputArgs, maxBuffer, copyOutput = true) {
  let result;
  try {
    result = await ctx.runFfmpeg([...inputArgs(input), ...outputArgs], {
      encoding: null, shell: false, windowsHide: true,
      timeout: C.TOOL_TIMEOUT_MS, maxBuffer
    });
  } catch (error) {
    throw new Error('تعذر تشغيل ffmpeg لفك الفيديو', { cause: error });
  }
  if (!result || result.error || result.status !== 0 || result.signal != null) {
    throw new Error('فشل تشغيل ffmpeg لفك الفيديو');
  }
  let stderr = '';
  if (typeof result.stderr === 'string') stderr = result.stderr;
  else if (result.stderr instanceof Uint8Array) {
    stderr = Buffer.from(result.stderr).toString('utf8');
  } else if (result.stderr != null) {
    throw new Error('خرج سجل فك الترميز غير صالح');
  }
  // Error-level logging must be empty even when FFmpeg exits successfully.
  if (stderr.trim()) {
    throw new Error('فشل فك ترميز الفيديو رغم اكتمال العملية');
  }
  // encoding:null is part of the runner contract. Never reinterpret a decoded
  // text string as raw pixels; equal byte counts would not establish integrity.
  if (!(result.stdout instanceof Uint8Array)) {
    throw new Error('خرج فك الترميز غير صالح');
  }
  if (result.stdout.length > maxBuffer) {
    throw new Error('تغطية الإطارات تتجاوز حد خرج فك الترميز');
  }
  // RGB batches are consumed before the next decode. Wrap their existing
  // storage instead of temporarily allocating a second complete raw batch.
  return copyOutput ? Buffer.from(result.stdout) :
    Buffer.from(result.stdout.buffer, result.stdout.byteOffset, result.stdout.byteLength);
}

async function nativeMeasurements(ctx, input) {
  const stdout = await run(ctx, input, [
    '-vf', 'format=yuv420p,blackdetect=d=0:pix_th=0.10:pic_th=0.98,' +
      'scdet=threshold=10,signalstats,metadata=mode=print:file=-',
    '-fps_mode', 'passthrough', '-f', 'null', '-'
  ], C.MAX_BUFFER);
  const log = stdout.toString('utf8'), parsed = parseFrameRecords(log);
  if (parsed.length !== input.frameCount) {
    throw new Error('تغطية الإطارات الأصلية غير مكتملة');
  }
  const origin = parsed[0]?.pts;
  const records = parsed.map((record, i) => {
    const t = relativeTime(record.pts, origin);
    if (record.frameIndex !== i || !Number.isFinite(record.pts) ||
        !Number.isFinite(t) || t < 0 || t >= input.duration ||
        (i > 0 && record.pts <= parsed[i - 1].pts)) {
      throw new Error('توقيت الإطارات الأصلية غير صالح');
    }
    if (!Number.isFinite(record.ydif) || record.ydif < 0 || record.ydif > 255 ||
        !Number.isFinite(record.score) || record.score < 0 || record.score > 100) {
      throw new Error('مقاييس الإطارات الأصلية غير صالحة');
    }
    return {
      ...record, sourceTimestamp: record.pts, pts: t,
      sceneTime: Number.isFinite(record.sceneTime)
        ? relativeTime(record.sceneTime, origin) : NaN
    };
  });
  for (let i = 1; i < records.length; i++) {
    if (records[i].pts <= records[i - 1].pts) {
      throw new Error('توقيت الإطارات الأصلية غير صالح');
    }
  }
  const readings = records.slice(1).map(record => ({
    t: record.pts, sourceTimestamp: record.sourceTimestamp, ydif: record.ydif
  }));
  const perSecond = Array.from({ length: Math.ceil(input.duration) }, (_, second) => {
    const rows = readings.filter(row => row.t >= second && row.t < second + 1);
    return {
      start: second, end: Math.min(second + 1, input.duration),
      comparisonCount: rows.length,
      meanYdif: rows.length ? rows.reduce((sum, row) => sum + row.ydif, 0) / rows.length : null,
      maxYdif: rows.length ? Math.max(...rows.map(row => row.ydif)) : null
    };
  });
  return {
    records, origin, black: blackSpans(log, origin, input.duration),
    cuts: sceneCuts(records, input.duration),
    measurement: {
      decodedFrameCount: records.length, baselineExcluded: true,
      units: 'luma-levels-per-adjacent-native-frame',
      timestampSource: 'ffmpeg-metadata',
      readings, perSecond
    }
  };
}

function blackSpans(log, origin, duration) {
  const spans = [];
  let start = null, last = -Infinity;
  for (const line of log.split(/\r?\n/)) {
    if (!line.includes('lavfi.black_start') && !line.includes('lavfi.black_end')) continue;
    const match = line.trim().match(
      /^lavfi\.black_(start|end)=([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)$/i);
    if (!match) throw new Error('بيانات السواد غير صالحة');
    const time = relativeTime(Number(match[2]), origin);
    if (!Number.isFinite(time) || time < 0 || time > duration || time < last) {
      throw new Error('توقيت السواد غير صالح');
    }
    if (match[1].toLowerCase() === 'start') {
      if (start !== null || time >= duration) throw new Error('بداية السواد مكررة أو غير صالحة');
      start = time;
    } else {
      if (start === null || time <= start) throw new Error('نهاية السواد بلا بداية صالحة');
      spans.push({ start, end: time });
      start = null;
    }
    last = time;
  }
  if (start !== null) spans.push({ start, end: duration });
  return spans;
}

async function sampledMeasurements(ctx, config, records) {
  const { input, grayCount, excluded, retained, mask } = config;
  // Choose the frame displayed at each 10 Hz timestamp using the verified
  // native timeline. This preserves the round-up sample convention without
  // relying on fps EOF timing or output -t handling with copied timestamps.
  const sources = Array.from({ length: grayCount }, (_, i) =>
    sourceAt(records, i / C.FPS, input.duration));
  const indices = [...new Set(sources.map(source => source.sourceFrameIndex))]
    .sort((a, b) => a - b);
  const selected = indices.map(index => `eq(n,${index})`).join('+');
  const bytes = await run(ctx, input, [
    '-vf', `select='${selected}',scale=${W}:${H}:flags=area,format=gray`,
    '-fps_mode', 'passthrough',
    '-c:v', 'rawvideo', '-pix_fmt', 'gray', '-threads:v', '1',
    '-f', 'rawvideo', 'pipe:1'
  ], C.METER_MAX_BUFFER);
  if (bytes.length !== indices.length * SIZE) {
    throw new Error('تغطية الإطارات الرمادية غير مكتملة أو مبتورة');
  }
  const decoded = new Map(indices.map((index, i) =>
    [index, bytes.subarray(i * SIZE, (i + 1) * SIZE)]));
  const frames = sources.map((source, i) =>
    [i / C.FPS, decoded.get(source.sourceFrameIndex)]);
  // Decode through EOF without output time/frame limits. Repeated samples
  // reference a decoded source frame only within its verified display interval.
  // Reuse only pure APIs, never the unrestricted file decoder.
  const compatibilityFreezeMeter = measureFrames(frames, input.duration);
  const full = [], caption = [];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1][1], b = frames[i][1];
    let changed = 0, kept = 0;
    for (let p = 0; p < SIZE; p++) {
      if (Math.abs(a[p] - b[p]) > C.DIFFERENCE) {
        changed++;
        if (!excluded[p]) kept++;
      }
    }
    full.push({ t: i / C.FPS, changeShare: changed / SIZE });
    caption.push({ t: i / C.FPS, changeShare: kept / retained });
  }
  const common = {
    fps: C.FPS, width: W, height: H, differenceThreshold: C.DIFFERENCE,
    interpretation: 'قياس عينات؛ قد توجد تغيّرات بين العينات'
  };
  return {
    full: { ...common, ...summarizeReadings(full, input.duration) },
    caption: {
      ...common, mask, retainedPixelCount: retained,
      ...summarizeReadings(caption, input.duration)
    },
    compatibilityFreezeMeter
  };
}

function freezeSignals(native, sampled) {
  return sampled.caption.stretches.map(span => {
    const nativeCutTimestamps = native.cuts
      .filter(cut => cut.timestamp > span.start && cut.timestamp < span.end)
      .map(cut => cut.timestamp);
    return {
      ...span, nativeCutTimestamps,
      type: nativeCutTimestamps.length ? 'low-change-with-cuts' : 'suspected-freeze',
      status: 'review',
      message: nativeCutTimestamps.length
        ? 'العينات قليلة التغيّر وتتخللها إشارات قطع؛ يلزم فحص اللقطات'
        : 'تغيّر منخفض في العينات؛ يلزم فحص اللقطات'
    };
  });
}

function eventPlan(native, signals, duration, limit) {
  const black = native.black.map(span => ({
    type: 'black', timestamp: (span.start + span.end) / 2, evidence: { ...span }
  }));
  const cuts = native.cuts.map(cut => ({
    type: 'cut', timestamp: cut.timestamp, evidence: { ...cut }
  }));
  const freezes = signals.map(({ type, status, message, ...span }) => ({
    type: type === 'suspected-freeze' ? 'freeze' : type,
    timestamp: (span.start + span.end) / 2, evidence: span
  }));
  const peaks = native.measurement.perSecond.flatMap(bin => {
    if (!(bin.maxYdif > 0)) return [];
    const peak = native.measurement.readings.find(row =>
      row.t >= bin.start && row.t < bin.end && row.ydif === bin.maxYdif);
    return [{ type: 'peak', timestamp: peak.t, evidence: { ydif: peak.ydif } }];
  }).sort((a, b) => b.evidence.ydif - a.evidence.ydif || a.timestamp - b.timestamp);
  const groups = [black, cuts, freezes, peaks], selected = [];
  const selectedByFrames = new Map();
  const candidateCount = groups.reduce((sum, group) => sum + group.length, 0);
  for (let i = 0; groups.some(group => i < group.length); i++) {
    for (const group of groups) {
      const event = group[i];
      if (!event) continue;
      const start = Math.max(0, event.timestamp - 0.5);
      const end = Math.min(duration, event.timestamp + 0.5);
      const center = event.timestamp;
      const times = [
        start, (start + center) / 2, center,
        center + (end - center) / 3,
        center + 2 * (end - center) / 3,
        end - Math.min((end - start) / 12, 0.0001)
      ];
      if (event.type === 'peak' || event.type === 'cut') {
        const index = sourceAt(native.records, center, duration).sourceFrameIndex;
        times.splice(1, 4, ...[-1, 0, 1, 2].map(offset => {
          const record = native.records[
            Math.max(0, Math.min(native.records.length - 1, index + offset))
          ];
          return Math.max(start, Math.min(end, record.pts));
        }));
      }
      times.sort((a, b) => a - b);
      const key = times.map(time =>
        sourceAt(native.records, time, duration).sourceFrameIndex).join(',');
      const existing = selectedByFrames.get(key);
      if (existing) {
        existing.triggers.push(event);
        existing.mergedCount++;
      } else if (selected.length < limit) {
        const strip = {
          ...event, start, end, times, triggers: [event], mergedCount: 0
        };
        selected.push(strip);
        selectedByFrames.set(key, strip);
      }
    }
  }
  const mergedCount = selected.reduce((sum, event) => sum + event.mergedCount, 0);
  return {
    candidateCount, omittedCount: candidateCount - selected.length - mergedCount,
    mergedCount, mergedStripCount: selected.filter(event => event.mergedCount > 0).length,
    events: selected
  };
}

function sourceAt(records, time, duration) {
  let low = 0, high = records.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (records[middle].pts <= time) low = middle;
    else high = middle - 1;
  }
  const source = records[low], end = records[low + 1]?.pts ?? duration;
  if (!(source.pts <= time && time < end)) {
    throw new Error('لا توجد صورة مصدر تغطي الوقت المطلوب');
  }
  return {
    sourceFrameIndex: source.frameIndex, sourceTimestamp: source.sourceTimestamp,
    sourceStart: source.pts, sourceEnd: end
  };
}

const GLYPHS = Object.freeze({
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  '.': ['000', '000', '000', '000', '010'],
  '-': ['000', '000', '111', '000', '000'],
  ' ': ['000', '000', '000', '000', '000']
});

function renderTimestamps(bytes, layout) {
  for (const label of layout.labels) {
    if (4 + label.text.length * 8 - 2 > W) throw new Error('التوقيت أطول من مساحة الصورة');
    for (let i = 0; i < label.text.length; i++) {
      const glyph = GLYPHS[label.text[i]];
      if (!glyph) throw new Error('تعذر رسم الوقت');
      for (let y = 0; y < 10; y++) {
        for (let x = 0; x < 6; x++) {
          if (glyph[Math.floor(y / 2)][Math.floor(x / 2)] !== '1') continue;
          const px = label.x + 4 + i * 8 + x, py = label.y + 4 + y;
          const offset = (py * layout.width + px) * 3;
          bytes.fill(255, offset, offset + 3);
        }
      }
    }
  }
  return bytes;
}

// Fixed RGB8/filter-zero PNG encoding, independently decoded before return.
const CRC_TABLE = Object.freeze(Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
}));
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length, 0);
  body.copy(bytes, 4);
  bytes.writeUInt32BE(crc32(body), bytes.length - 4);
  return bytes;
}
function png(rgb, width, height) {
  if (!(rgb instanceof Uint8Array) || rgb.length !== width * height * 3) {
    throw new Error('حجم الصورة غير صالح');
  }
  const stride = width * 3 + 1, rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    rows.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * stride + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const bytes = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 6 })), chunk('IEND', Buffer.alloc(0))
  ]);
  let offset = 8;
  const compressed = [];
  for (const type of ['IHDR', 'IDAT', 'IEND']) {
    const length = bytes.readUInt32BE(offset);
    if (bytes.toString('ascii', offset + 4, offset + 8) !== type ||
        offset + length + 12 > bytes.length ||
        crc32(bytes.subarray(offset + 4, offset + 8 + length)) !==
          bytes.readUInt32BE(offset + 8 + length)) {
      throw new Error('تعذر التحقق من الصورة');
    }
    if (type === 'IDAT') compressed.push(bytes.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  const decoded = zlib.inflateSync(Buffer.concat(compressed), { maxOutputLength: rows.length });
  if (offset !== bytes.length || bytes.readUInt32BE(16) !== width ||
      bytes.readUInt32BE(20) !== height || !decoded.equals(rows)) {
    throw new Error('تعذر التحقق من الصورة');
  }
  return bytes;
}

async function copyRgbBatch(ctx, input, indices, destinations) {
  const selected = indices.map(index => `eq(n,${index})`).join('+');
  const raw = await run(ctx, input, [
    '-vf', `select='${selected}',scale=${W}:${H}:flags=area,format=rgb24`,
    '-fps_mode', 'passthrough', '-frames:v', String(indices.length),
    '-c:v', 'rawvideo', '-pix_fmt', 'rgb24', '-threads:v', '1',
    '-f', 'rawvideo', 'pipe:1'
  ], indices.length * RGB_SIZE + 65536, false);
  if (raw.length !== indices.length * RGB_SIZE) {
    throw new Error('تغطية صور الورقة غير مكتملة أو مبتورة');
  }
  for (let i = 0; i < indices.length; i++) {
    const pixels = raw.subarray(i * RGB_SIZE, (i + 1) * RGB_SIZE);
    const imageHash = hash(png(pixels, W, H)), pixelHash = hash(pixels);
    for (const { plan, tile } of destinations.get(indices[i])) {
      const { rect } = tile;
      for (let y = 0; y < H; y++) {
        pixels.copy(plan.plain, ((rect.y + y) * SHEET_WIDTH + rect.x) * 3,
          y * W * 3, (y + 1) * W * 3);
      }
      tile.imageHash = imageHash;
      tile.pixelHash = pixelHash;
    }
  }
  // Only destination copies and hash strings escape this function.
}

async function sheetFor(ctx, plan) {
  const { plain, tiles, firstTile } = plan;
  const layout = {
    width: SHEET_WIDTH, height: SHEET_HEIGHT,
    labels: tiles.map((tile, i) => ({
      x: tile.rect.x, y: tile.rect.y + H,
      text: `${firstTile + i + 1} ${tile.requestedTime.toFixed(3)} ${tile.sourceTimestamp.toFixed(3)}`
    }))
  };
  let rendered, timestampMode = 'rendered';
  try {
    const expected = renderTimestamps(Buffer.from(plain), layout);
    if (ctx.renderTimestamps === undefined) {
      rendered = expected;
    } else {
      const candidate = await ctx.renderTimestamps(Buffer.from(plain), {
        width: layout.width, height: layout.height,
        labels: layout.labels.map(label => ({ ...label }))
      });
      if (!(candidate instanceof Uint8Array) || candidate.length !== expected.length) {
        throw new Error('خرج رسم الوقت غير صالح');
      }
      // Snapshot before verification. Checking only the footage would accept
      // an unchanged image with missing labels as successfully timestamped.
      rendered = Buffer.from(candidate);
      if (!rendered.equals(expected)) throw new Error('تعذر التحقق من رسم الوقت');
    }
  } catch {
    // Neither the renderer's bytes nor its mutable layout are reused here.
    rendered = plain;
    timestampMode = 'manifest-only';
  }
  const bytes = png(rendered, SHEET_WIDTH, SHEET_HEIGHT), sha256 = hash(bytes);
  // Content alone is insufficient: plain fallback sheets can have identical
  // pixels while their requested times or source timestamps differ.
  const identity = hash(Buffer.from(JSON.stringify({
    version: 1, sheetId: plan.id, kind: plan.kind, sha256, timestampMode,
    event: plan.event ?? null, tiles
  }), 'utf8'));
  const attachmentId = `visual-${identity}`;
  return {
    id: plan.id, attachmentId, kind: plan.kind,
    width: SHEET_WIDTH, height: SHEET_HEIGHT,
    mimeType: 'image/png', bytes, byteLength: bytes.length, sha256, timestampMode,
    ...(plan.event ? { event: plan.event } : {}),
    tiles: tiles.map(tile => ({ ...tile, attachmentId, sheetHash: sha256 }))
  };
}

function verifiedCoverage(references, duration, fps) {
  const ordinary = references.filter(ref => ref.kind === 'coverage');
  const buckets = Array.from({ length: Math.ceil(duration) }, (_, start) => {
    const end = Math.min(start + 1, duration);
    const tiles = ordinary.filter(ref => ref.requestedTime >= start && ref.requestedTime < end);
    if (!tiles.length || tiles.some(ref =>
      !(ref.sourceStart <= ref.requestedTime && ref.requestedTime < ref.sourceEnd))) {
      throw new Error('تغطية الصور لا تشمل كل ثانية');
    }
    return { start, end, tileIds: tiles.map(tile => tile.id) };
  });
  return { verified: true, requestedFps: fps, tileCount: ordinary.length, buckets };
}

async function collectVisual(ctx, options = {}) {
  const config = configuration(ctx, options), { input } = config;
  const native = await nativeMeasurements(ctx, input);
  const sampled = await sampledMeasurements(ctx, config, native.records);
  const signals = freezeSignals(native, sampled);
  const events = eventPlan(native, signals, input.duration, config.maxEventStrips);
  const plans = [];
  for (let offset = 0; offset < config.times.length; offset += 6) {
    plans.push({
      id: `coverage-${String(offset / 6 + 1).padStart(4, '0')}`,
      kind: 'coverage', times: config.times.slice(offset, offset + 6)
    });
  }
  for (let i = 0; i < events.events.length; i++) {
    const { times, ...event } = events.events[i];
    plans.push({
      id: `event-${String(i + 1).padStart(4, '0')}`, kind: 'event', times, event
    });
  }
  const batchCapacity = Math.floor((C.MAX_BUFFER - 65536) / RGB_SIZE);
  if (batchCapacity < 1) throw new RangeError('حد خرج صور RGB غير كاف');
  const destinations = new Map();
  let tileCount = 0;
  for (const plan of plans) {
    plan.firstTile = tileCount;
    plan.plain = Buffer.alloc(SHEET_WIDTH * SHEET_HEIGHT * 3, 16);
    plan.tiles = plan.times.map((time, i) => ({
      id: `tile-${String(tileCount + i + 1).padStart(6, '0')}`,
      sheetId: plan.id, kind: plan.kind, requestedTime: time,
      ...sourceAt(native.records, time, input.duration),
      rect: {
        x: (i % 3) * W, y: Math.floor(i / 3) * (H + LABEL_HEIGHT),
        width: W, height: H
      },
      imageHash: null, imageHashEncoding: 'png-rgb8-filter0-deflate6',
      pixelHash: null, pixelHashEncoding: 'rgb24-row-major'
    }));
    tileCount += plan.tiles.length;
    for (const tile of plan.tiles) {
      const index = tile.sourceFrameIndex;
      if (!destinations.has(index)) destinations.set(index, []);
      destinations.get(index).push({ plan, tile });
    }
  }
  const indices = [...destinations.keys()].sort((a, b) => a - b);
  for (let offset = 0; offset < indices.length; offset += batchCapacity) {
    await copyRgbBatch(ctx, input,
      indices.slice(offset, offset + batchCapacity), destinations);
  }
  const sheets = [];
  for (const plan of plans) {
    sheets.push(await sheetFor(ctx, plan));
    plan.plain = null;
  }
  const coverage = verifiedCoverage(
    sheets.flatMap(sheet => sheet.tiles), input.duration, config.fps);
  const imageReferences = sheets.flatMap(sheet => sheet.tiles);
  const fallbackSheets = sheets.filter(sheet => sheet.timestampMode === 'manifest-only');
  const { opening } = sampled.caption;
  const defects = [
    ...native.black.map(span => ({
      type: 'black', status: 'measured', ...span,
      message: 'فترة سوداء مقاسة'
    })),
    ...signals,
    ...native.cuts.map(cut => ({
      type: 'cut', status: 'review', ...cut,
      message: 'إشارة قطع محتمل في الصورة الكاملة؛ يلزم فحص اللقطات'
    })),
    ...(opening.complete && opening.belowThreshold ? [{
      type: 'weak-opening', status: 'review',
      start: opening.start, end: opening.end,
      changeShare: opening.changeShare, threshold: C.OPENING_SHARE,
      comparisonCount: opening.comparisonCount,
      maskProvenance: sampled.caption.mask.provenance,
      message: 'تغيّر منخفض في عينات أول ثانيتين؛ يلزم فحص بصري'
    }] : [])
  ];
  return {
    version: 1, sheets, imageReferences, coverage,
    attachments: sheets.map(sheet => ({
      id: sheet.attachmentId, sheetId: sheet.id,
      filename: `${sheet.attachmentId}.png`, kind: sheet.kind,
      mimeType: sheet.mimeType, width: sheet.width, height: sheet.height,
      byteLength: sheet.byteLength, sha256: sheet.sha256,
      timestampMode: sheet.timestampMode,
      tileIds: sheet.tiles.map(tile => tile.id),
      imageHashes: sheet.tiles.map(tile => tile.imageHash),
      requestedTimes: sheet.tiles.map(tile => tile.requestedTime),
      sourceTimestamps: sheet.tiles.map(tile => tile.sourceTimestamp)
    })),
    measurements: {
      fullFrame: { native: native.measurement, sampled: sampled.full },
      captionExcluded: sampled.caption,
      compatibilityFreezeMeter: sampled.compatibilityFreezeMeter
    },
    defects,
    eventCoverage: {
      candidateCount: events.candidateCount,
      selectedCount: events.events.length, omittedCount: events.omittedCount,
      mergedCount: events.mergedCount, mergedStripCount: events.mergedStripCount
    },
    checkAvailability: {
      coverage: { available: true },
      verifiedImages: { available: true },
      nativeSignalstats: { available: true },
      blackDetection: { available: true },
      captionExcluded: { available: true, maskProvenance: config.mask.provenance },
      opening: {
        available: opening.complete,
        reason: opening.complete ? null : 'مدة الفيديو غير كافية؛ يلزم ثانيتان كاملتان'
      },
      compatibilityFreezeMeter: { available: true },
      adjacentComparison: {
        available: native.measurement.readings.length > 0,
        reason: native.measurement.readings.length ? null : 'يوجد إطار مرجعي فقط'
      },
      eventStrips: { available: events.events.length > 0 },
      renderedTimestamps: {
        available: fallbackSheets.length === 0,
        reason: fallbackSheets.length ? 'التوقيت محفوظ في البيان مع صور عادية' : null
      },
      direction: { available: false, reason: 'فرق البكسلات لا يحدد اتجاه الحركة' },
      smoothness: { available: false, reason: 'فرق البكسلات لا يثبت سلاسة الحركة' },
      modelAnalysis: { available: false, reason: 'لم ينفذ تحليل نموذج' }
    },
    warnings: fallbackSheets.map(sheet => ({
      sheetId: sheet.id, message: 'تعذر رسم الوقت؛ استخدم توقيت البيان'
    }))
  };
}

module.exports = { collectVisual };

