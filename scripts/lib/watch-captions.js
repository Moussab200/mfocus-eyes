'use strict';

const { parseSrt } = require('./srt-from-words');
const {
  parseCaptionAss, parseCaptionKit, measureCaptionRows,
} = require('./film-caption-check');

function problem(code, message, locations) {
  return Object.assign(new Error(message), { code, locations });
}

function parseSrtCues(input, file) {
  const source = [{ path: file }];
  if (typeof input !== 'string') {
    throw problem('invalid-captions', 'يلزم نص SRT.', source);
  }

  // Use exactly the strict parser's trimming and block separators for locations.
  const normalized = input.replace(/\r\n?/gu, '\n');
  const leadingLength = normalized.length - normalized.trimStart().length;
  let line = normalized.slice(0, leadingLength).split('\n').length;
  const pieces = normalized.trim().split(/(\n(?:[ \t]*\n)+)/u);
  const starts = [];
  for (const [index, piece] of pieces.entries()) {
    if (index % 2 === 0) starts.push(line);
    line += piece.split('\n').length - 1;
  }

  let parsed;
  try {
    parsed = parseSrt(input);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw problem('invalid-srt', 'تنسيق SRT غير صالح.', source);
  }
  const ids = new Set();
  let previousEnd = 0;
  return parsed.map((cue, index) => {
    const locations = [{ path: file, line: starts[index] + 1 }];
    const id = `srt:${cue.index}`;
    if (!Number.isSafeInteger(cue.index) || cue.index < 1 || ids.has(id)) {
      throw problem('invalid-cue-id', 'معرّف SRT غير صالح أو مكرر.', locations);
    }
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) ||
        cue.start < previousEnd || cue.end <= cue.start) {
      throw problem('invalid-cue', 'توقيت SRT غير صالح أو متداخل.', locations);
    }
    if (/<\/?[a-z][^>]*>|<(?:!--|\?|![a-z])|&(?:#\d+|#x[0-9a-f]+|[a-z]+);|\{\s*(?:\\|[yfsoc]:)|\\[Nnh]/iu.test(cue.text)) {
      throw problem('unsupported-srt', 'أوامر عرض SRT هذه غير مدعومة.', locations);
    }
    ids.add(id);
    previousEnd = cue.end;
    return { id, start: cue.start, end: cue.end, text: cue.text, locations };
  });
}

// Content and source names are supplied by the caller; this module performs no I/O.
// ASS cues retain individual source rows. Dwell occurrences merge only equal,
// continuously displayed text; cue gaps do not establish missing speech.
function checkCaptions(options = {}) {
  const result = {
    status: 'UNVERIFIED',
    cues: [], wordTimings: [], defects: [], readingTime: null,
    availability: {
      captions: 'UNVERIFIED', readingTime: 'UNVERIFIED', correspondence: 'UNVERIFIED',
    },
    limitations: ['مطابقة الملف الجانبي للتعليقات المحروقة UNVERIFIED.'],
  };
  const fail = (code, message, locations = []) => ({
    ...result, status: 'FAIL',
    defects: [{ code, message, locations }],
  });
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    return fail('invalid-input', 'خيارات فحص التعليقات غير صالحة.');
  }
  const file = options.captionPath === undefined ? '<captions>' : options.captionPath;
  if (typeof file !== 'string' || !file.trim()) {
    return fail('invalid-source', 'اسم مصدر التعليقات غير صالح.');
  }
  const source = [{ path: file }];
  if (options.captions === undefined) {
    return {
      ...result,
      defects: [{ code: 'missing-captions', message: 'التعليقات غير متاحة.', locations: source }],
    };
  }
  try {
    let cues;
    let wordTimings = [];
    if (options.format === 'srt') {
      cues = parseSrtCues(options.captions, file);
    } else if (options.format === 'ass') {
      cues = parseCaptionAss(options.captions, file);
    } else if (options.format === 'kit') {
      ({ cues, wordTimings } = parseCaptionKit(options.captions, file));
    } else {
      throw problem('unsupported-format', 'صيغة التعليقات غير مدعومة.', source);
    }
    if (!cues.length) throw problem('empty-cues', 'التعليقات بلا مقاطع.', source);
    for (const cue of cues) {
      const directionOverride = cue.text.match(/[\u202D\u202E]/u);
      if (directionOverride) {
        const code = directionOverride[0].codePointAt(0).toString(16).toUpperCase();
        throw problem('caption-direction-override',
          `محرف الاتجاه U+${code} غير مسموح في نص التعليق.`, cue.locations);
      }
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(cue.text)) {
        throw problem('unsupported-caption-text',
          'محارف التحكم في نص التعليق غير مدعومة.', cue.locations);
      }
    }

    const hasDuration = Number.isFinite(options.pictureDuration) && options.pictureDuration > 0;
    // A temporary endpoint validates row compatibility only. Measurements are
    // published only when the caller supplies a valid picture endpoint.
    const duration = hasDuration ? options.pictureDuration
      : cues.reduce((end, cue) => Math.max(end, cue.end), 0);
    const measured = measureCaptionRows(cues, duration);
    const base = {
      ...result, cues, wordTimings,
      availability: {
        ...result.availability,
        captions: 'AVAILABLE',
        readingTime: hasDuration ? 'AVAILABLE' : 'UNVERIFIED',
      },
    };
    if (!hasDuration) {
      return {
        ...base,
        defects: [{
          code: 'missing-picture-duration',
          message: 'نهاية الصورة غير متاحة؛ مدة القراءة ESTIMATE غير متحققة.',
          locations: source,
        }],
      };
    }
    const defects = measured.shortOccurrences.map(occurrence => ({
      code: 'short-reading-time', label: 'ESTIMATE',
      message: 'مدة عرض التعليق أقصر من مدة القراءة المقدرة ESTIMATE.',
      ...occurrence,
    }));
    return {
      ...base,
      status: defects.length ? 'REVIEW' : 'PASS',
      defects,
      readingTime: {
        thresholdLabel: 'ESTIMATE', minimumSeconds: 0.8, graphemesPerSecond: 17,
        pictureDuration: duration,
        correspondence: 'UNVERIFIED',
        totalOccurrences: measured.occurrences.length,
        shortOccurrences: measured.shortOccurrences,
      },
    };
  } catch (error) {
    if (!error.code) throw error;
    return fail(error.code, error.message, error.locations?.length ? error.locations : source);
  }
}

module.exports = { checkCaptions };

