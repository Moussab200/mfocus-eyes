'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const childProcess = require('node:child_process');

const BASE_WIDTH = 1080;
const FRAME_WIDTH = 540;
const SAMPLE_COUNT = 9;
const MAX_SIDE = 480;
const SIMILARITY = 0.92;
const REFERENCE_SCALES = [1, 0.9, 0.95, 1.05, 1.1];
const BADGE_SCALES = [
  1, 0.7, 0.75, 0.6, 0.65, 0.8, 0.85, 0.9, 0.95, 1.05, 1.1, 1.15, 1.2,
];
const BADGE_REFERENCE = path.resolve(__dirname, '../../test/fixtures/eyes/badge-ref.png');
const BADGE_WIDTH = 250;
const BADGE_HEIGHT = 40;
// سجل الاختبارات المرفق: أقل حاضر 0.915485، وأعلى غائب 0.005208.
// الحد داخل مجال الفصل؛ يعاد التحقق منه على اللقطات الأربع في الاختبار.
const BADGE_SIMILARITY = 0.90;
const BADGE_WHITE_MIN = 192;
const BADGE_EDGE_FLOOR = 8;
const BRAND_MEDIA_TIMEOUT_MS = 90000;
const SAMPLE_HEIGHT = 1920;
const MAX_BUFFER = Math.max(
  SAMPLE_COUNT * MAX_SIDE * MAX_SIDE * 3,
  BASE_WIDTH * SAMPLE_HEIGHT * 3,
) + 1024 * 1024;

function run(binary, args) {
  return new Promise((resolve, reject) => {
    childProcess.execFile(binary, args, {
      shell: false,
      windowsHide: true,
      encoding: 'buffer',
      timeout: BRAND_MEDIA_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
    }, (error, stdout) => {
      if (error) {
        reject(new Error(`تعذر إكمال ${binary}؛ تحقق من الملف والأداة والمهلة.`));
        return;
      }
      resolve(stdout);
    });
  });
}


async function localFile(filename) {
  if (typeof filename !== 'string' || !filename || filename.includes('\0')) {
    throw new Error('يلزم مسار ملف محلي صالح.');
  }
  if (/^[\\/]{2}/.test(filename) ||
      (/^[a-z][a-z0-9+.-]*:/i.test(filename) &&
       !/^[a-z]:[\\/]/i.test(filename))) {
    throw new Error('تقبل ملفات محلية فقط.');
  }

  const resolved = path.resolve(filename);
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    throw new Error('الملف المحلي غير متاح للقراءة.');
  }
  if (!stat.isFile()) throw new Error('المسار ليس ملفا عاديا.');
  return resolved;
}

async function probe(filename) {
  const data = await run('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file',
    '-select_streams', 'V:0',
    '-show_entries',
    'stream=width,height,duration:stream_tags=rotate:stream_side_data=rotation:format=duration',
    '-of', 'json', filename,
  ]);
  let metadata;
  try {
    metadata = JSON.parse(data.toString('utf8'));
  } catch {
    throw new Error('بيانات الفيديو غير صالحة.');
  }

  const stream = metadata.streams?.[0];
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width <= 0 || height <= 0) {
    throw new Error('أبعاد الصورة غير صالحة.');
  }

  const rotation = Number(
    stream.side_data_list?.find((entry) => entry.rotation !== undefined)?.rotation ??
    stream.tags?.rotate ?? 0,
  );
  if (!Number.isFinite(rotation) || rotation % 90 !== 0) {
    throw new Error('زاوية دوران العرض غير مدعومة؛ يلزم مضاعف 90 درجة.');
  }
  const swapped = Math.abs(rotation % 180) === 90;

  const streamDuration = Number(stream.duration);
  const duration = Number.isFinite(streamDuration) && streamDuration > 0
    ? streamDuration
    : Number(metadata.format?.duration);
  return {
    width: swapped ? height : width,
    height: swapped ? width : height,
    duration,
  };
}

async function decode(filename, width, height, duration, reference = false, seek) {
  const isVideo = duration !== undefined;
  const filters = [];

  if (isVideo) {
    filters.push(
      'setpts=PTS-STARTPTS',
      `fps=fps=${SAMPLE_COUNT}/${duration}:start_time=0:round=near`,
    );
  }
  filters.push(`scale=${width}:${height}:flags=area`);

  const pixels = await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror',
    '-threads', seek === undefined ? '1' : '4', '-filter_threads', '1',
    '-protocol_whitelist', 'file',
    ...(seek === undefined ? [] : ['-ss', seek.toFixed(6)]),
    '-i', filename, '-map', '0:V:0', '-an', '-sn', '-dn',
    '-vf', filters.join(','),
    '-frames:v', String(isVideo ? SAMPLE_COUNT : 1), '-threads:v', '1',
    '-pix_fmt', reference ? 'rgba' : 'rgb24', '-f', 'rawvideo', 'pipe:1',
  ]);

  const expected = width * height * (reference ? 4 : 3) * (isVideo ? SAMPLE_COUNT : 1);
  if (pixels.length !== expected) {
    throw new Error('تغطية العينات غير مكتملة؛ لا يمكن تأكيد العلامة.');
  }
  return pixels;
}

function edgeFrame(pixels, width, height) {
  const channels = pixels.length === width * height * 4 ? 4 : 3;
  let minimumAlpha = 255;
  let maximumAlpha = 0;
  if (channels === 4) {
    for (let offset = 3; offset < pixels.length; offset += 4) {
      minimumAlpha = Math.min(minimumAlpha, pixels[offset]);
      maximumAlpha = Math.max(maximumAlpha, pixels[offset]);
    }
  }
  const useAlpha = channels === 4 &&
    (minimumAlpha < maximumAlpha || maximumAlpha === 0);

  const gray = new Float64Array(width * height);
  for (let index = 0; index < gray.length; index += 1) {
    const offset = index * channels;
    gray[index] = useAlpha ? pixels[offset + 3] : (
      77 * pixels[offset] + 150 * pixels[offset + 1] + 29 * pixels[offset + 2]
    ) / 256;
  }

  const values = new Float64Array(gray.length);
  const stride = width + 1;
  const sum = new Float64Array(stride * (height + 1));
  const energy = new Float64Array(sum.length);
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    let rowEnergy = 0;
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const right = y * width + Math.min(x + 1, width - 1);
      const down = Math.min(y + 1, height - 1) * width + x;
      const value = Math.hypot(gray[right] - gray[index], gray[down] - gray[index]);
      values[index] = value;
      rowSum += value;
      rowEnergy += value * value;
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + rowSum;
      energy[(y + 1) * stride + x + 1] =
        energy[y * stride + x + 1] + rowEnergy;
    }
  }
  return { values, sum, energy };
}

function template(pixels, width, height) {
  const { values } = edgeFrame(pixels, width, height);
  const points = [];
  let total = 0;
  let squared = 0;
  // نحسب الفروق التي يقع طرفاها داخل المرجع فقط.
  for (let y = 0; y < height - 1; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const value = values[y * width + x];
      total += value;
      squared += value * value;
      if (value > 0) points.push({ x, y, value });
    }
  }
  const count = (width - 1) * (height - 1);
  const energy = count > 0 ? Math.max(0, squared - total * total / count) : 0;
  if (points.length < 2 || energy <= 1e-12) {
    throw new Error('المرجع لا يحتوي تفاصيل كافية لقياس الهوية.');
  }

  points.sort((a, b) => b.value - a.value);
  let remaining = squared;
  const ordered = points.map((point) => {
    remaining -= point.value * point.value;
    return { ...point, remaining: Math.max(0, remaining) };
  });
  return { width, height, points: ordered, total, count, energy };
}

function locate(frame, width, region, references) {
  const stride = width + 1;
  let best = { box: null, similarity: 0 };
  for (const reference of references) {
    for (let y = 0; y <= region.height - reference.height; y += 1) {
      for (let x = 0; x <= region.width - reference.width; x += 1) {
        const right = x + reference.width - 1;
        const bottom = y + reference.height - 1;
        const total =
          frame.sum[bottom * stride + right] -
          frame.sum[y * stride + right] -
          frame.sum[bottom * stride + x] +
          frame.sum[y * stride + x];
        const squared = Math.max(0,
          frame.energy[bottom * stride + right] -
          frame.energy[y * stride + right] -
          frame.energy[bottom * stride + x] +
          frame.energy[y * stride + x]);
        const energy = Math.max(0, squared - total * total / reference.count);
        if (energy <= 1e-12) continue;

        const denominator = Math.sqrt(reference.energy * energy);
        const correction = reference.total * total / reference.count;
        let dot = 0;
        let consumed = 0;
        let rejected = false;
        for (let index = 0; index < reference.points.length; index += 1) {
          const point = reference.points[index];
          const value = frame.values[(y + point.y) * width + x + point.x];
          dot += point.value * value;
          consumed += value * value;
          // حد أعلى رياضي؛ لا نستبعد موضعا يمكنه تحسين أفضل نتيجة.
          if ((index & 15) === 15) {
            const upper = dot +
              Math.sqrt(point.remaining * Math.max(0, squared - consumed)) -
              correction;
            if (upper + denominator * 1e-9 < best.similarity * denominator) {
              rejected = true;
              break;
            }
          }
        }
        if (rejected) continue;

        const similarity = Math.max(0, Math.min(1, (dot - correction) / denominator));
        if (similarity > best.similarity) {
          best = {
            box: { x, y, width: reference.width, height: reference.height },
            similarity,
          };
          if (similarity >= 1 - 1e-12) return best;
        }
      }
    }
  }
  return best;
}

function cropRgb(pixels, width, box) {
  const rowBytes = box.width * 3;
  const crop = Buffer.alloc(rowBytes * box.height);
  for (let row = 0; row < box.height; row += 1) {
    const start = ((box.y + row) * width + box.x) * 3;
    pixels.copy(crop, row * rowBytes, start, start + rowBytes);
  }
  return crop;
}

function publishedSize(source) {
  const height = Math.max(1, Math.round(source.height * FRAME_WIDTH / source.width));
  if (!Number.isSafeInteger(height) || FRAME_WIDTH * height * 3 > MAX_BUFFER) {
    throw new Error('أبعاد إطار فحص الشارة تتجاوز الحد المدعوم.');
  }
  return { width: FRAME_WIDTH, height };
}

function publishedParts(pixels) {
  const green = new Uint8Array(BADGE_WIDTH * BADGE_HEIGHT);
  for (let index = 0; index < green.length; index += 1) {
    const offset = index * 3;
    green[index] = pixels[offset + 1] > pixels[offset] &&
      pixels[offset + 1] > pixels[offset + 2] ? 1 : 0;
  }

  const visited = new Uint8Array(green.length);
  const queue = new Int32Array(green.length);
  let largest;
  for (let start = 0; start < green.length; start += 1) {
    if (!green[start] || visited[start]) continue;
    let head = 0;
    let tail = 1;
    let left = BADGE_WIDTH;
    let top = BADGE_HEIGHT;
    let right = 0;
    let bottom = 0;
    queue[0] = start;
    visited[start] = 1;
    while (head < tail) {
      const index = queue[head++];
      const x = index % BADGE_WIDTH;
      const y = Math.floor(index / BADGE_WIDTH);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      for (const next of [
        x > 0 ? index - 1 : -1,
        x + 1 < BADGE_WIDTH ? index + 1 : -1,
        y > 0 ? index - BADGE_WIDTH : -1,
        y + 1 < BADGE_HEIGHT ? index + BADGE_WIDTH : -1,
      ]) {
        if (next < 0 || !green[next] || visited[next]) continue;
        visited[next] = 1;
        queue[tail++] = next;
      }
    }
    if (!largest || tail > largest.count) {
      largest = { left, top, right, bottom, count: tail };
    }
  }

  const tileWidth = largest ? largest.right - largest.left + 1 : 0;
  const tileHeight = largest ? largest.bottom - largest.top + 1 : 0;
  if (!largest || tileWidth < 2 || tileHeight < 2 ||
      tileWidth < tileHeight / 2 || tileWidth > tileHeight * 2 ||
      largest.left >= BADGE_WIDTH / 2 || largest.right >= BADGE_WIDTH - 3) {
    throw new Error('تعذر تحديد المربع الأخضر في مرجع الشارة.');
  }

  const left = Math.max(0, largest.left - 1);
  const top = Math.max(0, largest.top - 1);
  const right = Math.min(BADGE_WIDTH, largest.right + 2);
  const bottom = Math.min(BADGE_HEIGHT, largest.bottom + 2);
  return {
    logo: { x: left, y: top, width: right - left, height: bottom - top },
    site: { x: right, y: 0, width: BADGE_WIDTH - right, height: BADGE_HEIGHT },
  };
}

function publishedEdges(pixels, width, height) {
  const gray = new Float64Array(width * height);
  const horizontal = new Float64Array(gray.length);
  const smooth = new Float64Array(gray.length);
  for (let index = 0; index < gray.length; index += 1) {
    const offset = index * 3;
    gray[index] = (
      77 * pixels[offset] + 150 * pixels[offset + 1] + 29 * pixels[offset + 2]
    ) / 256;
  }

  // تنعيم ثابت قبل قياس الاتجاه، لتحمل اختلافات الترميز وحواف البكسلات.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      horizontal[index] = (
        gray[y * width + Math.max(0, x - 1)] +
        2 * gray[index] +
        gray[y * width + Math.min(width - 1, x + 1)]
      ) / 4;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      smooth[index] = (
        horizontal[Math.max(0, y - 1) * width + x] +
        2 * horizontal[index] +
        horizontal[Math.min(height - 1, y + 1) * width + x]
      ) / 4;
    }
  }

  const dx = new Float64Array(gray.length);
  const dy = new Float64Array(gray.length);
  const strength = new Float64Array(gray.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const gx = smooth[y * width + Math.min(width - 1, x + 1)] -
        smooth[y * width + Math.max(0, x - 1)];
      const gy = smooth[Math.min(height - 1, y + 1) * width + x] -
        smooth[Math.max(0, y - 1) * width + x];
      strength[index] = Math.hypot(gx, gy);
      const divisor = Math.max(BADGE_EDGE_FLOOR, strength[index]);
      dx[index] = gx / divisor;
      dy[index] = gy / divisor;
    }
  }
  return { dx, dy, strength };
}

function publishedTemplate(pixels, width, edges, box, inset) {
  const points = [];
  let totalX = 0;
  let totalY = 0;
  let squared = 0;
  const height = pixels.length / (width * 3);
  // التنعيم ثم الفرق المركزي يحتاجان بكسلين حول نقطة القياس.
  // نستبعد حدود القص حتى لا تعتمد المقارنة على خلفية خارج المرجع.
  const left = Math.max(2, box.x + inset);
  const top = Math.max(2, box.y + inset);
  const right = Math.min(width - 2, box.x + box.width - inset);
  const bottom = Math.min(height - 2, box.y + box.height - inset);
  // القناع مأخوذ من الحروف البيضاء داخل المرجع، وليس من خلفية المشهد.
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = y * width + x;
      const offset = index * 3;
      if (Math.min(pixels[offset], pixels[offset + 1], pixels[offset + 2]) <
          BADGE_WHITE_MIN || edges.strength[index] < BADGE_EDGE_FLOOR) continue;
      const dx = edges.dx[index];
      const dy = edges.dy[index];
      points.push({ x, y, dx, dy });
      totalX += dx;
      totalY += dy;
      squared += dx * dx + dy * dy;
    }
  }
  const count = points.length;
  const energy = count > 0
    ? Math.max(0, squared - (totalX * totalX + totalY * totalY) / count)
    : 0;
  if (count < 2 || energy <= 1e-12) {
    throw new Error('المرجع لا يحتوي حروفا بيضاء كافية لقياس الهوية.');
  }
  return { box, points, count, totalX, totalY, energy };
}

function publishedCorrelation(frame, width, x, y, reference) {
  let totalX = 0;
  let totalY = 0;
  let squared = 0;
  let dot = 0;
  for (const point of reference.points) {
    const index = (y + point.y) * width + x + point.x;
    const dx = frame.dx[index];
    const dy = frame.dy[index];
    totalX += dx;
    totalY += dy;
    squared += dx * dx + dy * dy;
    dot += point.dx * dx + point.dy * dy;
  }
  const energy = Math.max(0,
    squared - (totalX * totalX + totalY * totalY) / reference.count);
  if (energy <= 1e-12) return 0;
  const correction = (
    reference.totalX * totalX + reference.totalY * totalY
  ) / reference.count;
  return Math.max(0, Math.min(1,
    (dot - correction) / Math.sqrt(reference.energy * energy)));
}

function publishedGreenPoints(pixels, width, box) {
  const points = [];
  for (let y = box.y + 2; y < box.y + box.height - 2; y += 2) {
    for (let x = box.x + 2; x < box.x + box.width - 2; x += 2) {
      const offset = (y * width + x) * 3;
      const difference = pixels[offset + 1] -
        Math.max(pixels[offset], pixels[offset + 2]);
      if (difference > 0) points.push({ x, y, difference });
    }
  }
  if (points.length === 0) {
    throw new Error('تعذر تحديد المربع الأخضر في مرجع الشارة.');
  }
  const differences = points.map(point => point.difference).sort((a, b) => a - b);
  const minimum = differences[Math.floor(differences.length / 2)] / 2;
  return points.filter(point => point.difference >= minimum);
}

async function preparePublishedBadge(scaled) {
  const filename = await localFile(BADGE_REFERENCE);
  const dimensions = await probe(filename);
  if (dimensions.width !== BADGE_WIDTH || dimensions.height !== BADGE_HEIGHT) {
    throw new Error('أبعاد مرجع الشارة المعتمد يجب أن تكون 250×40.');
  }

  const original = await decode(filename, BADGE_WIDTH, BADGE_HEIGHT);
  const boxes = publishedParts(original);
  const region = {
    width: scaled.width,
    height: Math.floor(scaled.height * 0.25),
  };
  const references = [];
  for (const factor of BADGE_SCALES) {
    const width = Math.round(BADGE_WIDTH * factor);
    const height = Math.round(BADGE_HEIGHT * factor);
    if (width > region.width || height > region.height) continue;
    const pixels = factor === 1
      ? original
      : await decode(filename, width, height);
    const edges = publishedEdges(pixels, width, height);
    const parts = {};
    for (const kind of ['logo', 'site']) {
      const source = boxes[kind];
      const x = Math.floor(source.x * width / BADGE_WIDTH);
      const y = Math.floor(source.y * height / BADGE_HEIGHT);
      const right = Math.ceil((source.x + source.width) * width / BADGE_WIDTH);
      const bottom = Math.ceil((source.y + source.height) * height / BADGE_HEIGHT);
      const box = { x, y, width: right - x, height: bottom - y };
      parts[kind] = publishedTemplate(
        pixels, width, edges, box, kind === 'logo' ? 2 : 0,
      );
    }
    references.push({
      width,
      height,
      parts,
      green: publishedGreenPoints(pixels, width, parts.logo.box),
    });
  }
  if (references.length === 0) {
    throw new Error('منطقة البحث أصغر من مرجع الشارة.');
  }
  return { region, references };
}

function locatePublishedBadge(pixels, width, prepared) {
  const { region, references } = prepared;
  const crop = cropRgb(pixels, width, { x: 0, y: 0, ...region });
  const frame = publishedEdges(crop, region.width, region.height);
  let best = { x: 0, y: 0, reference: null, similarity: 0 };

  search: for (const reference of references) {
    for (let y = 0; y <= region.height - reference.height; y += 1) {
      for (let x = 0; x <= region.width - reference.width; x += 1) {
        let green = 0;
        for (const point of reference.green) {
          const offset = ((y + point.y) * region.width + x + point.x) * 3;
          if (crop[offset + 1] > crop[offset] &&
              crop[offset + 1] > crop[offset + 2]) green += 1;
        }
        let similarity = green / reference.green.length;
        if (similarity <= best.similarity) continue;
        for (const kind of ['logo', 'site']) {
          similarity = Math.min(similarity, publishedCorrelation(
            frame, region.width, x, y, reference.parts[kind],
          ));
          if (similarity <= best.similarity) break;
        }
        if (similarity > best.similarity) {
          best = { x, y, reference, similarity };
          if (similarity >= 1 - 1e-12) break search;
        }
      }
    }
  }

  const result = {
    logo: { box: null, similarity: 0 },
    site: { box: null, similarity: 0 },
  };
  if (!best.reference) return result;
  for (const kind of ['logo', 'site']) {
    const box = best.reference.parts[kind].box;
    result[kind] = {
      box: { ...box, x: best.x + box.x, y: best.y + box.y },
      similarity: best.similarity,
    };
  }
  return result;
}

async function matchBrandFrame(framePath) {
  const filename = await localFile(framePath);
  const source = await probe(filename);
  const scaled = publishedSize(source);
  const prepared = await preparePublishedBadge(scaled);
  const pixels = await decode(filename, scaled.width, scaled.height);
  const matches = locatePublishedBadge(pixels, scaled.width, prepared);
  const result = {};
  for (const kind of ['logo', 'site']) {
    const match = matches[kind];
    const present = match.similarity >= BADGE_SIMILARITY;
    result[kind] = {
      present,
      box: originalBox(present ? match.box : null, source, scaled),
      similarity: match.similarity,
    };
  }
  return result;
}

function originalBox(box, source, scaled) {
  if (!box) return null;
  const x = Math.round(box.x * source.width / scaled.width);
  const y = Math.round(box.y * source.height / scaled.height);
  return {
    x,
    y,
    width: Math.round((box.x + box.width) * source.width / scaled.width) - x,
    height: Math.round((box.y + box.height) * source.height / scaled.height) - y,
  };
}

async function checkBrand(videoPath, opts = {}) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError('خيارات فحص العلامة يجب أن تكون كائنا.');
  }

  const result = {
    logo: { present: null, box: null, frames: [] },
    site: { present: null, frames: [] },
    defects: [],
  };
  const labels = { logo: 'الشعار', site: 'اسم الموقع Mfocusfacts.com' };
  const unverified = (kind, reason) => {
    result.defects.push({
      t: null,
      kind: `${kind}_unverified`,
      severity: 'blocking',
      evidence: `UNVERIFIED: ${labels[kind]}: ${reason}`,
    });
  };

  const references = { logo: opts.logoRef, site: opts.siteRef };
  const pending = [];
  for (const kind of ['logo', 'site']) {
    if (references[kind] === null) {
      unverified(kind, 'لم يقدم مرجع؛ لا يمكن تأكيد الوجود.');
    } else {
      pending.push(kind);
    }
  }
  if (pending.length === 0) return result;

  let filename;
  let source;
  try {
    filename = await localFile(videoPath);
    source = await probe(filename);
    if (!Number.isFinite(source.duration) || source.duration <= 0) {
      throw new Error('مدة الفيديو غير صالحة.');
    }
  } catch (error) {
    for (const kind of pending) unverified(kind, error.message);
    return result;
  }

  const vertical = (source.width === BASE_WIDTH || source.width === 2 * BASE_WIDTH) &&
    source.height === SAMPLE_HEIGHT * source.width / BASE_WIDTH;
  const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height));
  const scaled = {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  };
  let publishedScaled;
  let published;
  let publishedFailure;
  if (pending.some(kind => references[kind] === undefined)) {
    try {
      publishedScaled = publishedSize(source);
      published = await preparePublishedBadge(publishedScaled);
    } catch (error) {
      publishedFailure = error;
    }
  }

  const ready = [];
  for (const kind of pending) {
    try {
      if (references[kind] === undefined) {
        if (publishedFailure) throw publishedFailure;
        ready.push({ kind, published, threshold: BADGE_SIMILARITY });
        continue;
      }

      const referencePath = await localFile(references[kind]);
      const dimensions = await probe(referencePath);
      const region = kind === 'logo'
        ? {
          width: Math.ceil(scaled.width * 0.4),
          height: Math.ceil(scaled.height * 0.25),
        }
        : scaled;
      const baseWidth = dimensions.width * scaled.width / source.width;
      const baseHeight = dimensions.height * scaled.height / source.height;
      const templates = [];
      const sizes = new Set();
      for (const factor of REFERENCE_SCALES) {
        const width = Math.max(1, Math.round(baseWidth * factor));
        const height = Math.max(1, Math.round(baseHeight * factor));
        const size = `${width}x${height}`;
        if (sizes.has(size) || width > region.width || height > region.height) continue;
        sizes.add(size);
        const pixels = await decode(referencePath, width, height, undefined, true);
        templates.push(template(pixels, width, height));
      }
      if (templates.length === 0) {
        throw new Error('المرجع أكبر من منطقة البحث عند مقياس الفيديو.');
      }
      ready.push({ kind, region, references: templates, threshold: SIMILARITY });
    } catch (error) {
      unverified(kind, error.message);
    }
  }
  if (ready.length === 0) return result;

  const measurements = { logo: [], site: [] };
  try {
    const frameSize = scaled.width * scaled.height * 3;
    const customReady = ready.some(item => !item.published);
    const publishedReady = ready.some(item => item.published);
    const batch = customReady && !vertical
      ? await decode(filename, scaled.width, scaled.height, source.duration)
      : null;

    for (let index = 0; index < SAMPLE_COUNT; index += 1) {
      const t = index * source.duration / SAMPLE_COUNT;
      let pixels;
      if (customReady) {
        pixels = vertical
          ? await decode(filename, scaled.width, scaled.height, undefined, false, t)
          : batch.subarray(index * frameSize, (index + 1) * frameSize);
      }
      const badgePixels = publishedReady
        ? await decode(
          filename, publishedScaled.width, publishedScaled.height, undefined, false, t,
        )
        : null;
      let frame;
      let publishedMatches;
      for (const { kind, region, references: templates, published, threshold } of ready) {
        let match;
        if (published) {
          publishedMatches ??= locatePublishedBadge(
            badgePixels, publishedScaled.width, published,
          );
          match = publishedMatches[kind];
        } else {
          frame ??= edgeFrame(pixels, scaled.width, scaled.height);
          match = locate(frame, scaled.width, region, templates);
        }
        const present = match.similarity >= threshold;
        measurements[kind].push({
          t,
          present,
          box: originalBox(
            present ? match.box : null, source, published ? publishedScaled : scaled,
          ),
          similarity: match.similarity,
        });
      }
    }
  } catch (error) {
    for (const { kind } of ready) unverified(kind, error.message);
    return result;
  }

  for (const { kind, threshold } of ready) {
    const frames = measurements[kind];
    result[kind].frames = frames;
    const matched = frames.filter((frame) => frame.present).length;
    result[kind].present = matched > SAMPLE_COUNT / 2;
    if (kind === 'logo') {
      result.logo.box = frames.find((frame) => frame.present)?.box ?? null;
    }
    if (!result[kind].present) {
      result.defects.push({
        t: frames.find((frame) => !frame.present).t,
        kind: `${kind}_missing`,
        severity: 'blocking',
        evidence: `${labels[kind]}: تطابق في ${matched} من ${SAMPLE_COUNT} عينات؛ ` +
          `أفضل تشابه ${Math.max(...frames.map((frame) => frame.similarity)).toFixed(3)}؛ ` +
          `يلزم الظهور في الأغلبية، بحد تشابه ${threshold}؛ ` +
          'أفضل تشابه لكل عينة (ثانية:تشابه): ' +
          frames.map((frame) =>
            `${frame.t.toFixed(3)}:${frame.similarity.toFixed(3)}`).join('، ') + '.',
      });
    }
  }
  return result;
}

module.exports = { checkBrand, matchBrandFrame, BADGE_SIMILARITY };
