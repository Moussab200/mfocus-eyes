'use strict';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/iu.test(value);
const dimension = value => Number.isSafeInteger(value) && value > 0;
const identifier = value => typeof value === 'string' && value.trim() === value &&
  value.length > 0 && !/[\p{Cc}\p{Cf}]/u.test(value);
const roles = new Set(['label', 'caption', 'mechanism']);

function problem(message, file, pointer = '') {
  return Object.assign(new Error(message), {
    code: 'invalid-layout', locations: [{ path: file, pointer }],
  });
}

function keys(value, expected, file, pointer) {
  if (!object(value) ||
      Object.keys(value).length !== expected.length ||
      !expected.every(key => Object.hasOwn(value, key))) {
    throw problem('حقول دليل التخطيط ناقصة أو غير مدعومة.', file, pointer);
  }
}

// Rectangles are supplied transformed visible bounds, never MF capabilities,
// caption baselines, inferred font metrics or interpolated geometry.
function parseLayout(input, file = 'layout.json') {
  if (typeof file !== 'string' || !file.trim()) {
    throw problem('اسم مصدر التخطيط غير صالح.', '<layout>');
  }
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw problem('دليل التخطيط ليس JSON صالحاً.', file);
    }
  }
  keys(value, [
    'version', 'videoSha256', 'width', 'height', 'captionBand', 'samples',
  ], file, '');
  if (value.version !== 1 || !hash(value.videoSha256) ||
      !dimension(value.width) || !dimension(value.height)) {
    throw problem('نسخة دليل التخطيط أو البصمة أو الأبعاد غير صالحة.', file);
  }
  keys(value.captionBand, ['top', 'bottom'], file, '/captionBand');
  const { top, bottom } = value.captionBand;
  if (!Number.isFinite(top) || !Number.isFinite(bottom) ||
      top < 0 || bottom > 1 || bottom <= top) {
    throw problem('حدود شريط التعليقات غير صالحة.', file, '/captionBand');
  }
  if (!Array.isArray(value.samples)) {
    throw problem('يلزم مصفوفة عينات التخطيط.', file, '/samples');
  }
  let previousTime = -1;
  const knownRoles = new Map();
  const samples = Array.from(value.samples, (sample, sampleIndex) => {
    const pointer = `/samples/${sampleIndex}`;
    keys(sample, ['t', 'boxes'], file, pointer);
    if (!Number.isFinite(sample.t) || sample.t < 0 || sample.t <= previousTime ||
        !Array.isArray(sample.boxes)) {
      throw problem('زمن عينة التخطيط أو صناديقها غير صالحة.', file, pointer);
    }
    previousTime = sample.t;
    const ids = new Set();
    const boxes = Array.from(sample.boxes, (box, boxIndex) => {
      const location = `${pointer}/boxes/${boxIndex}`;
      keys(box, ['id', 'role', 'x', 'y', 'w', 'h', 'visible'], file, location);
      const right = box.x + box.w;
      const bottom = box.y + box.h;
      if (!identifier(box.id) || ids.has(box.id) || !roles.has(box.role) ||
          (knownRoles.has(box.id) && knownRoles.get(box.id) !== box.role) ||
          typeof box.visible !== 'boolean' ||
          ![box.x, box.y, box.w, box.h, right, bottom].every(Number.isFinite) ||
          box.w <= 0 || box.h <= 0 || right <= box.x || bottom <= box.y) {
        throw problem('معرّف الصندوق أو دوره أو حدوده غير صالحة.', file, location);
      }
      ids.add(box.id);
      knownRoles.set(box.id, box.role);
      return {
        id: box.id, role: box.role,
        x: box.x, y: box.y, w: box.w, h: box.h, visible: box.visible,
      };
    });
    return { t: sample.t, boxes };
  });
  return {
    version: 1, videoSha256: value.videoSha256.toLowerCase(),
    width: value.width, height: value.height,
    captionBand: { top, bottom }, samples,
  };
}

function intersection(left, right) {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const endX = Math.min(left.x + left.w, right.x + right.w);
  const endY = Math.min(left.y + left.h, right.y + right.h);
  return endX > x && endY > y ? { x, y, w: endX - x, h: endY - y } : null;
}

function outsideFrame(box) {
  const right = box.x + box.w;
  const bottom = box.y + box.h;
  const rectangles = [];
  if (box.x < 0) rectangles.push({
    x: box.x, y: box.y, w: Math.min(right, 0) - box.x, h: box.h,
  });
  if (right > 1) rectangles.push({
    x: Math.max(box.x, 1), y: box.y, w: right - Math.max(box.x, 1), h: box.h,
  });
  const x = Math.max(box.x, 0);
  const endX = Math.min(right, 1);
  if (endX > x && box.y < 0) rectangles.push({
    x, y: box.y, w: endX - x, h: Math.min(bottom, 0) - box.y,
  });
  if (endX > x && bottom > 1) rectangles.push({
    x, y: Math.max(box.y, 1), w: endX - x, h: bottom - Math.max(box.y, 1),
  });
  return rectangles;
}

function outsideBand(box, band) {
  const end = box.y + box.h;
  const rectangles = [];
  if (box.y < band.top) rectangles.push({
    x: box.x, y: box.y, w: box.w, h: Math.min(end, band.top) - box.y,
  });
  if (end > band.bottom) rectangles.push({
    x: box.x, y: Math.max(box.y, band.bottom),
    w: box.w, h: end - Math.max(box.y, band.bottom),
  });
  return rectangles;
}

function measureSamples(layout, file) {
  const defects = [];
  const band = {
    x: 0, y: layout.captionBand.top,
    w: 1, h: layout.captionBand.bottom - layout.captionBand.top,
  };
  layout.samples.forEach((sample, sampleIndex) => {
    const visible = sample.boxes.flatMap((box, index) => box.visible ? [{
      box, location: { path: file, pointer: `/samples/${sampleIndex}/boxes/${index}` },
    }] : []);
    const add = (code, message, entries, geometry) => defects.push({
      code, message, t: sample.t,
      boxIds: entries.map(entry => entry.box.id),
      locations: entries.map(entry => entry.location),
      ...geometry,
    });
    visible.forEach((entry, index) => {
      const { box } = entry;
      const outside = outsideFrame(box);
      if (outside.length) {
        add('off-frame', 'حدود صندوق ظاهر تتجاوز الإطار.', [entry], { outside });
      }
      if (box.role === 'caption') {
        const outside = outsideBand(box, layout.captionBand);
        if (outside.length) {
          add('caption-outside-band', 'تعليق ظاهر يتجاوز شريط التعليقات.', [entry], { outside });
        }
      } else {
        const overlap = intersection(box, band);
        if (overlap) {
          add('band-intrusion', 'عنوان أو آلية يدخل شريط التعليقات.', [entry], {
            intersection: overlap,
          });
        }
      }
      for (let otherIndex = index + 1; otherIndex < visible.length; otherIndex++) {
        const other = visible[otherIndex];
        if (box.role !== 'label' && other.box.role !== 'label') continue;
        const overlap = intersection(box, other.box);
        if (overlap) {
          add('box-overlap',
            'تقاطع حدود صندوق عنوان؛ لا يثبت أن الحروف غير مقروءة.',
            [entry, other], { intersection: overlap });
        }
      }
    });
  });
  return defects;
}

// requiredTimes is the caller's explicit observation schedule. Exact recorded
// times are required. PASS is limited to recorded observations; geometry between
// samples and a full-film layout verdict remain unverified.
function checkLayout(options = {}) {
  const result = {
    status: 'UNVERIFIED', availability: 'UNVERIFIED',
    scope: 'required-recorded-times', betweenSamples: 'UNVERIFIED',
    defects: [], samples: [], missingTimes: [],
    limitations: ['لا يثبت الدليل هندسة التخطيط بين العينات.'],
  };
  const unavailable = (code, message, locations = []) => ({
    ...result, reason: { code, message, locations },
  });
  if (!object(options)) {
    return unavailable('invalid-input', 'خيارات فحص التخطيط غير صالحة.');
  }
  const file = options.layoutPath === undefined ? 'layout.json' : options.layoutPath;
  if (options.layout === undefined) {
    return unavailable('missing-layout', 'دليل حدود التخطيط غير متاح.');
  }
  let parsed;
  try {
    parsed = parseLayout(options.layout, file);
  } catch (error) {
    if (error.code !== 'invalid-layout') throw error;
    return unavailable(error.code, error.message, error.locations);
  }
  if (!hash(options.videoSha256) || !dimension(options.width) ||
      !dimension(options.height) || !Number.isFinite(options.pictureDuration) ||
      options.pictureDuration <= 0) {
    return unavailable('missing-video-metadata',
      'بصمة الفيديو أو أبعاده أو نهاية صورته غير متاحة أو غير صالحة.');
  }
  if (parsed.videoSha256 !== options.videoSha256.toLowerCase() ||
      parsed.width !== options.width || parsed.height !== options.height) {
    return unavailable('video-mismatch', 'دليل التخطيط لا يطابق الفيديو المحدد.');
  }
  if (parsed.samples.some(sample => sample.t >= options.pictureDuration)) {
    return unavailable('sample-outside-video', 'زمن عينة التخطيط لا يقع داخل مدة الصورة.');
  }

  const measured = {
    ...result,
    samples: parsed.samples,
    defects: measureSamples(parsed, file),
  };
  const required = options.requiredTimes;
  if (!Array.isArray(required) || !required.length ||
      Array.from(required).some((time, index) =>
        !Number.isFinite(time) || time < 0 || time >= options.pictureDuration ||
        (index > 0 && time <= required[index - 1]))) {
    return {
      ...measured,
      reason: {
        code: 'missing-sampling-requirements',
        message: 'يلزم تحديد أزمنة فحص داخل مدة الصورة بترتيب تصاعدي دون تكرار.',
        locations: [{ path: file, pointer: '/samples' }],
      },
    };
  }
  const recorded = new Set(parsed.samples.map(sample => sample.t));
  const missingTimes = required.filter(time => !recorded.has(time));
  if (missingTimes.length) {
    return {
      ...measured,
      missingTimes,
      reason: {
        code: 'insufficient-samples',
        message: 'عينات التخطيط لا تغطي كل أزمنة الفحص المطلوبة.',
        locations: [{ path: file, pointer: '/samples' }],
      },
    };
  }
  return {
    ...measured,
    availability: 'AVAILABLE',
    status: measured.defects.length ? 'REVIEW' : 'PASS',
  };
}

module.exports = { parseLayout, checkLayout };

