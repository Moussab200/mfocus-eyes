'use strict';

const { audioMetrics } = require('../film-gate.js');
const { validateWords } = require('./word-timing-validate.js');
const { tokensOf } = require('./narration-compare.js');
const { authoredUnitComparison } = require('./film-caption-check.js');

const WINDOW = 0.05;
const SILENCE_DB = -35;
const MIN_NARRATION_GAP_SECONDS = 1.2;
const MAX_FILM_SILENCE_RATIO = 0.15;
const CAPTION_TOLERANCE = 0.2;
const EPS = 1e-8;
const NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;

// runtime.ffmpeg(outputArgs) يضيف مدخل الفيلم المحصور وخيارات التشغيل الآمن.
// يعيد {code, stdout, stderr}؛ المخارج نصوص UTF-8 أو Buffer.
// clocks.words وclocks.cues: video أو audio أو container.
// video وaudio وقت من بداية المسار؛ container طابع وقت الحاوية.
function numeric(value) {
  if (typeof value !== 'number' &&
      (typeof value !== 'string' || value !== value.trim() || !NUMBER.test(value))) {
    return null;
  }
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function logText(value) {
  if (typeof value === 'string') return value;
  return Buffer.isBuffer(value) ? value.toString('utf8') : null;
}

function analysisFailed(log) {
  if (typeof log !== 'string') return false;
  return [
    /\[(?:error|fatal|panic)\]/i,
    /(?:^|\]\s*)\s*(?:error|failure|failed to|could not|cannot|unable to)\b[^\r\n]*\b(?:decod(?:e|er|ing)|codec|demux(?:er|ing)?|filter(?:graph|chain|ing|s)?)\b/im,
    /\b(?:(?:decoding|demuxing) (?:error|failure|failed)|(?:decoder|demuxer)(?: \([^)\r\n]*\))? (?:failed|not found)|unknown (?:decoder|demuxer)|no (?:decoder|demuxer) (?:could be )?found|no such filter|filter(?:graph|chain|ing|s)? (?:failed|not found))\b/i,
    /\b(?:decod(?:e|er|ing)|demux(?:er|ing)?|filter(?:graph|chain|ing|s)?) (?:error|failure)[ \t]*:/i,
    /\berror (?:while processing (?:the )?decoded data|sending frames to consumers|applying (?:options?|filters?)|setting (?:an? )?option)\b/i,
    /\bfailed to configure (?:input|output) pad\b/i,
    /\b(?:invalid data found when processing input|conversion failed|(?:input|output) buffer exhausted)\b/i,
    /\b[1-9]\d* decoding errors?\b/i
  ].some(pattern => pattern.test(log));
}

function normalizeLog(log) {
  return typeof log !== 'string' ? log : log.replace(
    /^(?:[ \t]*\[[^\]\r\n]*\])+[ \t]*/gm,
    prefix => prefix.replace(
      /\[(?:trace|debug|verbose|info|warning)\][ \t]*/gi, ''
    ).trimStart()
  );
}

function normalize(text) {
  const letters = /^[\p{L}\p{M}]+$/u;
  const superscripts = '⁰¹²³⁴⁵⁶⁷⁸⁹';
  const source = text
    .replace(/[٠-٩۰-۹]/g, digit => {
      const code = digit.charCodeAt(0);
      return String(code - (code >= 0x6f0 ? 0x6f0 : 0x660));
    })
    .replace(/[\u2212\uFE63\uFF0D]/g, '-')
    .replace(/\uFF0B/g, '+')
    .replace(/\u066B/g, '.')
    .replace(/\u066C/g, ',')
    .replace(/[\u066A\uFF05]/g, '%')
    .replace(/[\u2044\u2215]/g, '/')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, digits =>
      '^' + Array.from(digits, digit => superscripts.indexOf(digit)).join(''));
  const quantity = /^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  const candidates = /\^?[+-]?(?:\d[\d.,]*|\.\d[\d.,]*)(?:[eE][+-]?[\d.,]*)?|%+|[+\-°.,]/g;
  const normalized = [];
  let previous = '';
  let verified = true;
  let cursor = 0;
  const appendProse = fragment => {
    for (const token of tokensOf(fragment)) {
      // نحفظ علامات الحروف العربية، ونطبع لكنات بقية الحروف داخل الرمز نفسه.
      const value = !letters.test(token) ? token :
        /(?=\p{Script=Arabic})\p{L}/u.test(token) ?
          token.replace(/[\u0640\u064B-\u0652\u0670]/gu, '').normalize('NFC')
            .replace(/(?!\p{Script=Arabic})\p{L}\p{M}*/gu, part =>
              part.normalize('NFKD').replace(/\p{M}/gu, '')) :
          token.normalize('NFKD').replace(/[\p{M}\u0640]/gu, '');
      if (!value) continue;
      // تعجب الجملة بعد الحروف ترقيم؛ تبقى != وعلامات الكميات مثل 5!.
      if (value === '!' && letters.test(previous)) continue;
      normalized.push(value);
      previous = value;
    }
  };
  for (const match of source.matchAll(candidates)) {
    appendProse(source.slice(cursor, match.index));
    const raw = match[0];
    const end = match.index + raw.length;
    const power = raw.startsWith('^');
    const body = power ? raw.slice(1) : raw;
    // ترقيم الجملة بعد أس الوحدة مستقل؛ تبقى الكسور والأسس التالفة محفوظة للفحص.
    const suffix = power && /[.,]$/.test(body) &&
      !/[.,]$/.test(body.slice(0, -1)) &&
      quantity.test(body.slice(0, -1)) ? body.at(-1) : '';
    const number = suffix ? body.slice(0, -1) : body;
    // الفاصل المنفصل بين عددين ملتبس؛ لا نحذفه أو نجمع العددين.
    const detachedSeparator = (raw === '.' || raw === ',') &&
      NUMBER.test(previous) && /^\s*\d/.test(source.slice(end));
    if ((raw === '.' || raw === ',') && !detachedSeparator) {
      appendProse(raw);
    } else {
      const marker = raw === '%' || raw === '+' || raw === '-' || raw === '°';
      const before = source[match.index - 1] ?? '';
      const after = source[end] ?? '';
      const valid = marker || (
        quantity.test(number) &&
        !/[+\-.,]/.test(before) &&
        !(/^[+-]/.test(number) && /\d/.test(before)) &&
        !/[eE]/.test(after) &&
        !(suffix && /^\s*\d/.test(source.slice(end)))
      );
      if (!valid) verified = false;
      // لا نحذف التجميع إلا بعد التحقق؛ لا نحول القيمة أو نجمع أعداداً متباعدة.
      const value = valid && !marker ?
        number.replace(/,/g, '').replace(/E/g, 'e') : number;
      if (power) normalized.push('^');
      normalized.push(value);
      previous = value;
      if (suffix) appendProse(suffix);
    }
    cursor = end;
  }
  appendProse(source.slice(cursor));
  return { text: normalized.join(' '), verified };
}

function selectStream(streams) {
  if (streams.length === 1) return streams[0];
  const defaults = streams.filter(row => row.disposition?.default === 1);
  return defaults.length === 1 ? defaults[0] : null;
}

function overlap(a, b) {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

function mapRange(range, offset, duration) {
  const start = Math.max(0, range.start + offset);
  const end = Math.min(duration, range.end + offset);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ?
    { start, end } : null;
}

function readEnvelope(log, sampleRate, streamDuration, windowSamples) {
  if (typeof log !== 'string') throw new Error('غلاف الصوت مفقود.');
  const frames = [];
  let frame;
  for (const line of log.split(/\r?\n/)) {
    if (/^frame:/.test(line)) {
      const match = line.match(/^frame:(\d+)\s+pts:([-+]?\d+)\s+pts_time:(\S+)\s*$/);
      if (!match || Number(match[1]) !== frames.length) {
        throw new Error('ترتيب عينات الغلاف غير مكتمل.');
      }
      frame = { pts: numeric(match[2]), time: numeric(match[3]) };
      frames.push(frame);
    } else if (line.startsWith('lavfi.astats.Overall.')) {
      const match = line.match(
        /^lavfi\.astats\.Overall\.(RMS_level|Number_of_samples)=(\S+)\s*$/
      );
      if (!match) continue;
      if (!frame) throw new Error('قياس الغلاف بلا طابع وقت.');
      const key = match[1] === 'RMS_level' ? 'rmsDBFS' : 'count';
      if (Object.hasOwn(frame, key)) throw new Error('قياس الغلاف مكرر.');
      frame[key] = key === 'rmsDBFS' && /^-inf$/i.test(match[2]) ?
        '-Infinity' : numeric(match[2]);
    }
  }
  const expectedSamples = Math.round(streamDuration * sampleRate);
  if (!frames.length || !Number.isSafeInteger(expectedSamples) || expectedSamples < 1) {
    throw new Error('عينات الغلاف مفقودة أو المدة غير صالحة.');
  }
  let count = 0;
  for (const [index, row] of frames.entries()) {
    const expectedTime = count / sampleRate;
    // pts صحيح بوحدة العينة؛ pts_time مطبوع بدقة عشرية محدودة.
    const timeTolerance = Math.max(0.000001, Math.abs(expectedTime) * 0.00001);
    if (!Number.isSafeInteger(row.pts) || row.pts !== count ||
        row.time === null || !Number.isFinite(row.time) ||
        Math.abs(row.time - expectedTime) > timeTolerance ||
        !Number.isSafeInteger(row.count) || row.count < 1 ||
        row.count > windowSamples ||
        (index < frames.length - 1 && row.count !== windowSamples) ||
        (row.rmsDBFS !== '-Infinity' && !Number.isFinite(row.rmsDBFS))) {
      throw new Error('تغطية الغلاف غير مكتملة أو توقيتها ملتبس.');
    }
    count += row.count;
    if (!Number.isSafeInteger(count)) throw new Error('عدد عينات الغلاف غير صالح.');
  }
  if (count !== expectedSamples) {
    throw new Error('مدة الغلاف لا تطابق مدة المسار المقربة إلى أقرب عينة.');
  }
  return frames.map(row => ({
    start: row.pts / sampleRate,
    end: (row.pts + row.count) / sampleRate,
    rmsDBFS: row.rmsDBFS
  }));
}

function readSilence(log, duration, sampleRate) {
  if (typeof log !== 'string') throw new Error('سجل الصمت مفقود.');
  const intervals = [];
  const tolerance = 1 / sampleRate + EPS;
  let start = null;
  let previousEnd = 0;
  for (const line of log.split(/\r?\n/)) {
    const entry = line.match(
      /^\[(?:Parsed_)?silencedetect(?:_\d+)? @ [^\]\r\n]+\]\s*(.*)$/
    );
    if (!entry || !/\bsilence_(?:start|end)\b/.test(entry[1])) continue;
    const marker = entry[1].match(/\bsilence_(start|end)\s*[:=]\s*(\S+)/);
    const value = marker ? numeric(marker[2]) : null;
    if (value === null || value < -tolerance || value > duration + tolerance) {
      throw new Error('حدود الصمت غير صالحة.');
    }
    const time = Math.max(0, Math.min(duration, value));
    if (marker[1] === 'start') {
      if (start !== null || time < previousEnd - EPS) {
        throw new Error('ترتيب فترات الصمت غير صالح.');
      }
      start = time;
    } else {
      if (start === null || time <= start) {
        throw new Error('نهاية الصمت بلا بداية صالحة.');
      }
      intervals.push({ start, end: time });
      previousEnd = time;
      start = null;
    }
  }
  if (start !== null) {
    if (start >= duration) throw new Error('بداية الصمت خارج العينات المقاسة.');
    intervals.push({ start, end: duration });
  }
  return intervals;
}

function envelopeAlignment(intervals, samples, duration) {
  const total = intervals.reduce((sum, row) => sum + row.end - row.start, 0);
  const scores = [];
  for (let step = -20; step <= 20; step++) {
    const offset = step * WINDOW;
    if (intervals[0].start + offset < -EPS ||
        intervals.at(-1).end + offset > duration + EPS) continue;
    let wordIndex = 0;
    let sampleIndex = 0;
    let covered = 0;
    let active = 0;
    while (wordIndex < intervals.length && sampleIndex < samples.length) {
      const word = intervals[wordIndex];
      const shifted = { start: word.start + offset, end: word.end + offset };
      const sample = samples[sampleIndex];
      const seconds = overlap(shifted, sample);
      covered += seconds;
      if (sample.rmsDBFS !== '-Infinity' && sample.rmsDBFS > SILENCE_DB) {
        active += seconds;
      }
      if (shifted.end <= sample.end) wordIndex++;
      else sampleIndex++;
    }
    if (Math.abs(covered - total) <= 1e-7) {
      scores.push({ offset: Number(offset.toFixed(2)), score: active / total });
    }
  }
  const bestScore = scores.length ? Math.max(...scores.map(row => row.score)) : null;
  const candidates = bestScore === null ? [] :
    scores.filter(row => row.score >= bestScore - 0.02).map(row => row.offset);
  const best = candidates[0];
  // حدود الفيلم أو التغطية أو البحث قد تترك مرشحاً واحداً دون دليل مميز.
  const hasNeighbors = candidates.length === 1 &&
    scores.some(row => Math.abs(row.offset - best + WINDOW) < EPS) &&
    scores.some(row => Math.abs(row.offset - best - WINDOW) < EPS);
  const unique = bestScore > 0.5 && hasNeighbors;
  return {
    label: unique ? 'ESTIMATE' : 'UNVERIFIED',
    bestScore, candidates, appliedOffset: 0,
    searchSeconds: [-1, 1], stepSeconds: WINDOW,
    detail: unique ?
      'ESTIMATE: إزاحة محتملة ضمن نافذة البحث فقط؛ لم تُطبق ولا تثبت تطابق الكلام.' :
      'UNVERIFIED: الغلاف لا يحدد محاذاة وحيدة؛ لم تتغير التوقيتات.'
  };
}

async function collectAudio(ctx, { probe, words, cues, noAudio = false } = {}) {
  const keys = ['loudness', 'envelope', 'silence', 'words',
    'captions', 'wordSilence', 'alignment'];
  const measurements = Object.fromEntries(keys.map(key => [key, null]));
  const availability = Object.fromEntries(keys.map(key => [key, {
    available: false, status: 'unavailable', detail: 'المدخلات المطلوبة غير متاحة.'
  }]));
  const defects = [];
  const result = { measurements, defects, availability };
  const mark = (key, available, status, detail) => {
    availability[key] = { available, status, detail };
  };
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const video = selectStream(streams.filter(row =>
    row?.codec_type === 'video' && !row.disposition?.attached_pic));
  const duration = numeric(video?.duration);
  if (!(duration > 0) || !Number.isSafeInteger(video?.index) || video.index < 0 ||
      streams.filter(row => row?.index === video.index).length !== 1) {
    for (const key of keys) {
      mark(key, false, 'UNVERIFIED', 'UNVERIFIED: مسار الفيديو أو مدته غير محدد بوضوح.');
    }
    return result;
  }
  const add = (code, detail, range = null, extra = {}) => {
    defects.push({
      code, severity: 'warning', scope: range ? 'interval' : 'film',
      start: range?.start ?? 0, end: range?.end ?? duration, detail, ...extra
    });
  };
  const audios = streams.filter(row => row?.codec_type === 'audio');
  const audio = selectStream(audios);
  const videoStart = numeric(video.start_time);
  const audioStart = numeric(audio?.start_time);
  const difference = audioStart !== null && videoStart !== null ?
    audioStart - videoStart : null;
  const audioOffset = Number.isFinite(difference) ? difference : null;
  const clockOffset = kind => {
    switch (ctx?.clocks?.[kind]) {
      case 'video': return 0;
      case 'audio': return audioOffset;
      case 'container': return videoStart === null ? null : -videoStart;
      default: return null;
    }
  };

  let wordIntervals = null;
  if (words !== undefined && words !== null) {
    const source = Array.isArray(words) ? Array.from(words, row => {
      const record = Object(row);
      const hasWord = 'word' in record;
      const hasText = 'text' in record;
      const word = record.word;
      const text = record.text;
      const valid = (hasWord || hasText) &&
        (!hasWord || (typeof word === 'string' && word.trim() !== '')) &&
        (!hasText || (typeof text === 'string' && text.trim() !== '')) &&
        (!hasWord || !hasText || word.trim() === text.trim());
      return {
        word: valid ? (hasWord ? word : text) : '',
        start: record.start, end: record.end
      };
    }) : [];
    const validation = validateWords(source);
    const pacing = validation.problems.filter(problem =>
      /gap exceeds|Words per second/.test(problem));
    const malformed = validation.problems.filter(problem =>
      !/gap exceeds|Words per second/.test(problem));
    const offset = clockOffset('words');
    for (const problem of malformed) {
      const match = problem.match(/^Word (\d+):/);
      const index = match ? Number(match[1]) : null;
      const row = index === null ? null : source[index];
      const range = offset !== null && Number.isFinite(row?.start) &&
        Number.isFinite(row?.end) ? mapRange(row, offset, duration) : null;
      const code = /overlap/.test(problem) ? 'word-overlap' : 'word-invalid';
      add(code, code === 'word-overlap' ?
        'تتداخل أزمنة الكلمات؛ راجع ملف الكلمات.' :
        'نص الكلمة أو توقيتها غير صالح؛ راجع ملف الكلمات.',
      range, { severity: 'error', evidence: { index } });
    }
    const rows = [];
    let boundaryErrors = 0;
    for (const [index, row] of source.entries()) {
      if (!Number.isFinite(row?.start) || !Number.isFinite(row?.end)) continue;
      const start = offset === null ? null : row.start + offset;
      const end = offset === null ? null : row.end + offset;
      const negativeElapsed = ctx?.clocks?.words !== 'container' &&
        (row.start < 0 || row.end < 0);
      if (negativeElapsed || (offset !== null &&
          (!Number.isFinite(start) || !Number.isFinite(end) ||
            start < 0 || end > duration || (row.end > row.start && end <= start)))) {
        boundaryErrors++;
        const range = offset === null ? null : mapRange(row, offset, duration);
        add('word-boundary', 'توقيت كلمة سالب أو خارج حدود الفيديو أو غير قابل للتحويل.',
          range, {
            severity: 'error',
            evidence: {
              index,
              start: Number.isFinite(start) ? start : null,
              end: Number.isFinite(end) ? end : null
            }
          });
      }
      if (offset !== null && Number.isFinite(start) && Number.isFinite(end)) {
        rows.push({ word: row.word, start, end, index });
      }
    }
    const structureValid = malformed.length === 0 && boundaryErrors === 0;
    if (structureValid) {
      for (const problem of pacing) {
        add('word-pacing', /gap exceeds/.test(problem) ?
          'ESTIMATE: فجوة بين الكلمات تتجاوز 1.5 ثانية؛ قد تكون وقفة مقصودة.' :
          'ESTIMATE: معدل الكلمات خارج نطاق 1.5 إلى 5 كلمات في الثانية.',
        null, { label: 'ESTIMATE' });
      }
    }
    const valid = !structureValid ? false : offset === null ? null : true;
    measurements.words = {
      count: Array.isArray(words) ? source.length : null,
      valid, structureValid, pacingConcerns: structureValid ? pacing.length : 0,
      clock: ctx?.clocks?.words ?? null,
      intervals: offset === null ? null : rows
    };
    mark('words', offset !== null, offset === null ? 'UNVERIFIED' : 'measured',
      offset === null ? 'UNVERIFIED: مرجع وقت الكلمات غير معلوم.' :
        valid ? 'فُحصت بنية الكلمات وحدودها؛ المحتوى المنطوق غير متحقق منه.' :
          'فُحص الملف ووجدت أخطاء في نص الكلمات أو توقيتها.');
    if (valid) wordIntervals = rows;
  }

  if (cues !== undefined && cues !== null && wordIntervals) {
    const offset = clockOffset('cues');
    if (offset === null) {
      mark('captions', false, 'UNVERIFIED', 'UNVERIFIED: مرجع وقت الترجمة غير معلوم.');
    } else {
      const normalizedCues = Array.isArray(cues) ? Array.from(cues, row =>
        normalize(typeof row?.text === 'string' ? row.text : '')) : [];
      const mapped = Array.isArray(cues) ? Array.from(cues, (row, index) => ({
        text: normalizedCues[index].text,
        start: Number.isFinite(row?.start) ? row.start + offset : NaN,
        end: Number.isFinite(row?.end) ? row.end + offset : NaN
      })) : [];
      if (!mapped.length || mapped.some((row, index) => !row.text ||
          !Number.isFinite(row.start) || !Number.isFinite(row.end) ||
          row.start < 0 || row.end <= row.start || row.end > duration ||
          (index > 0 && row.start < mapped[index - 1].end))) {
        mark('captions', false, 'unavailable', 'نص الترجمة أو ترتيبها أو توقيتها غير صالح.');
        add('caption-invalid', 'تعذرت مقارنة الترجمة بسبب نص أو توقيت غير صالح.',
          null, { severity: 'error' });
      } else {
        const normalizedWords = wordIntervals.map(row => ({
          ...row, ...normalize(row.word)
        }));
        const tokens = normalizedWords.flatMap(row =>
          row.text.split(' ').filter(Boolean).map(text => ({
            text, start: row.start, end: row.end, index: row.index
          })));
        // نفحص التسلسل الكامل أيضاً؛ قد تتوزع العلامات على سجلات أو ترجمات.
        const syntaxValid = tokens.every((row, index) => {
          const before = tokens[index - 1]?.text ?? '';
          const after = tokens[index + 1]?.text ?? '';
          if (row.text === '%') return NUMBER.test(before);
          if (row.text === '+' || row.text === '-') {
            return NUMBER.test(after) && !/^[+-]/.test(after);
          }
          return true;
        });
        const verified = normalizedWords.every(row => row.text && row.verified) &&
          normalizedCues.every(row => row.verified) && syntaxValid;
        const matches = occurrences => {
          const captionTokens = occurrences.flatMap(row => row.cue.text.split(' '));
          return verified && tokens.length > 0 &&
            tokens.length === captionTokens.length &&
            tokens.every((row, index) => row.text === captionTokens[index]);
        };
        let occurrences = mapped.map((cue, index) => ({
          cue, first: index, last: index
        }));
        // المقارنة الخام أولاً حتى لا نحذف تكراراً منطوقاً حقيقياً.
        if (!matches(occurrences)) {
          const collapsed = [];
          for (const [index, cue] of mapped.entries()) {
            const previous = collapsed.at(-1);
            // نفحص الاتصال قبل تحويل الساعة؛ التقريب قد يخفي فجوة موجبة.
            if (previous && cues[previous.last].end === cues[index].start &&
                cues[previous.last].text === cues[index].text) {
              collapsed[collapsed.length - 1] = {
                ...previous, cue: { ...previous.cue, end: cue.end }, last: index
              };
            } else {
              collapsed.push({ cue, first: index, last: index });
            }
          }
          occurrences = collapsed;
        }
        const normalizedMatch = matches(occurrences);
        let cursor = 0;
        const comparisons = normalizedMatch ? occurrences.map(({ cue }) => {
          const count = cue.text.split(' ').length;
          const first = tokens[cursor];
          const last = tokens[cursor + count - 1];
          const split = tokens[cursor - 1]?.index === first.index ||
            tokens[cursor + count]?.index === last.index;
          cursor += count;
          return { cue, split, expected: { start: first.start, end: last.end } };
        }) : [];
        // نحتفظ بالحروف الأصلية، ونجمع السجلات لفحص الكميات الموزعة بينها.
        const authored = normalizedMatch ? authoredUnitComparison(
          wordIntervals.map(row => row.word).join(' '),
          '<words>',
          occurrences.map(({ first, last }) => ({
            text: cues[first].text,
            locations: Array.from({ length: last - first + 1 }, (_, index) => ({
              cueIndex: first + index
            }))
          }))
        ) : { failures: [], ambiguous: [] };
        for (const [issues, confirmed] of [
          [authored.failures, true], [authored.ambiguous, false]
        ]) {
          for (const issue of issues) {
            const indexes = [...new Set(issue.locations.map(row => row.cueIndex))];
            for (const index of indexes) {
              add(confirmed ? 'caption-unit-case' : 'caption-unit-case-ambiguous',
                confirmed ?
                  `رمز الوحدة «${issue.actualSymbol}» لا يطابق النص؛ استخدم «${issue.expectedSymbol}».` :
                  `UNVERIFIED: حالة رمز الوحدة «${issue.actualSymbol}» تحتاج مراجعة.`,
                mapped[index], {
                  severity: confirmed ? 'error' : 'warning',
                  ...(confirmed ? {} : { label: 'UNVERIFIED' }),
                  evidence: {
                    expectedSymbol: issue.expectedSymbol,
                    actualSymbol: issue.actualSymbol,
                    quantity: issue.quantity
                  }
                });
            }
          }
        }
        const textMatch = normalizedMatch && authored.failures.length === 0;
        const timingAvailable = textMatch && authored.ambiguous.length === 0 &&
          comparisons.every(row => !row.split);
        measurements.captions = {
          textMatch, intervals: mapped, toleranceSeconds: CAPTION_TOLERANCE,
          label: timingAvailable ? 'ESTIMATE' : 'UNVERIFIED',
          detail: 'مقارنة النصوص المقدمة فقط؛ لا تثبت تطابقها مع الكلام المسموع.'
        };
        mark('captions', timingAvailable, timingAvailable ? 'measured' : 'UNVERIFIED',
          timingAvailable ? 'قورنت النصوص وأزمنتها بعد توحيد الترقيم والتشكيل.' :
            'UNVERIFIED: اختلاف النصوص أو تقسيم سجل كلمة يمنع مقارنة الأزمنة دون تخمين.');
        if (!textMatch) {
          // لا نفترض مقابلة الكلمات؛ يغطي العيب مجال الترجمة المقدمة كاملاً.
          add('caption-text',
            'UNVERIFIED: النصوص مختلفة أو كتابة الكمية ملتبسة؛ تعذرت مقارنة الأزمنة.',
            { start: mapped[0].start, end: mapped.at(-1).end }, {
              label: 'UNVERIFIED',
              evidence: {
                expected: wordIntervals.map(row => row.word).join(' '),
                actual: cues.map(row => row.text).join(' ')
              }
            });
        }
        if (timingAvailable) {
          for (const [index, { cue, expected }] of comparisons.entries()) {
            const latestEnd = Math.min(
              expected.end + 0.7,
              comparisons[index + 1]?.expected.start ?? duration,
              duration
            );
            if (Math.abs(cue.start - expected.start) > CAPTION_TOLERANCE + EPS ||
                expected.end - cue.end > CAPTION_TOLERANCE + EPS ||
                cue.end > latestEnd + EPS) {
              add('caption-timing',
                'ESTIMATE: توقيت الترجمة يختلف عن توقيت الكلمات المطابقة نصياً.',
                cue, { label: 'ESTIMATE', evidence: { expected } });
            }
          }
        }
      }
    }
  }

  const audioKeys = ['loudness', 'envelope', 'silence', 'wordSilence', 'alignment'];
  const unavailable = (status, detail) => {
    for (const key of audioKeys) mark(key, false, status, detail);
  };
  if (noAudio) {
    unavailable('skipped', 'تُرك فحص الصوت بطلب --no-audio؛ لا توجد نتيجة صوتية.');
    return result;
  }
  if (!audio) {
    unavailable(audios.length ? 'UNVERIFIED' : 'unavailable', audios.length ?
      'UNVERIFIED: اختيار مسار الصوت ملتبس.' : 'لا يوجد مسار صوت للفحص.');
    return result;
  }
  const streamDuration = numeric(audio.duration);
  const sampleRate = numeric(audio.sample_rate);
  if (!Number.isSafeInteger(audio.index) || audio.index < 0 ||
      streams.filter(row => row?.index === audio.index).length !== 1 ||
      !(streamDuration > 0) || !Number.isSafeInteger(sampleRate) || sampleRate < 1 ||
      typeof ctx?.runtime?.ffmpeg !== 'function') {
    unavailable('unavailable', 'بيانات الصوت أو تشغيل الوسائط المحصور غير متاح.');
    return result;
  }
  const from = audioOffset === null ? 0 : Math.max(0, -audioOffset);
  const to = audioOffset === null ? streamDuration :
    Math.min(streamDuration, duration - audioOffset);
  if (!(to > from)) {
    unavailable('UNVERIFIED', 'UNVERIFIED: مسار الصوت خارج زمن الفيديو.');
    return result;
  }
  const windowSamples = Math.max(1, Math.round(sampleRate * WINDOW));
  const expectedSamples = Math.round(streamDuration * sampleRate);
  if (!Number.isSafeInteger(windowSamples) ||
      !Number.isSafeInteger(expectedSamples) || expectedSamples < 1) {
    unavailable('unavailable', 'مدة الصوت أو عدد عيناته غير صالح للتحليل.');
    return result;
  }
  let diagnosticFailure = false;
  const run = async filter => {
    try {
      const response = await ctx.runtime.ffmpeg([
        '-v', 'level+info', '-xerror',
        '-map', `0:${audio.index}`, '-vn', '-af', filter, '-f', 'null', '-'
      ]);
      if (!response) return null;
      const stdout = logText(response.stdout);
      const stderr = logText(response.stderr);
      if (analysisFailed(stdout) || analysisFailed(stderr)) {
        diagnosticFailure = true;
        return null;
      }
      if (response.code !== 0) return null;
      return {
        stdout: normalizeLog(stdout),
        stderr: normalizeLog(stderr)
      };
    } catch {
      return null;
    }
  };
  const origin = `asettb=expr=1/${sampleRate},asetpts=PTS-STARTPTS`;
  const trim = audioOffset === null ? '' :
    `atrim=start=${from}:end=${to},asetpts=PTS-STARTPTS,`;
  // لا نفترض أن التشغيل المحصور يسمح بتشغيلين متزامنين.
  const levelRun = await run(`${origin},${trim}` +
    `silencedetect=noise=${SILENCE_DB}dB:d=${WINDOW},` +
    'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json');
  const envelopeRun = await run(`${origin},asetnsamples=n=${windowSamples}:p=0,` +
    'astats=metadata=1:reset=1,ametadata=mode=print:file=-');

  if (diagnosticFailure) {
    add('audio-decode-error',
      'ظهرت أخطاء في تحليل الصوت؛ أعد تصدير المرشح من مصدر السرد النظيف، ثم افحص النسخة البديلة.',
      null, { severity: 'error', start: null, end: null });
  }
  let metrics = null;
  let localSilent = null;
  if (levelRun) {
    try {
      metrics = audioMetrics(levelRun.stderr, to - from).data;
    } catch {
      mark('loudness', false, 'unavailable', 'قياسات loudnorm النهائية مفقودة أو تالفة.');
    }
    if (metrics) {
      try {
        localSilent = readSilence(levelRun.stderr, to - from, sampleRate);
      } catch {
        mark('silence', false, 'unavailable', 'سجل الصمت ناقص أو غير صالح.');
      }
    } else {
      mark('silence', false, 'unavailable', 'تحليل الصوت النهائي غير مكتمل.');
    }
  } else {
    mark('loudness', false, 'unavailable',
      'تعذر تحليل شدة الصوت والذروة؛ راجع سلامة مسار الصوت والمرشحات ثم أعد الفحص.');
    mark('silence', false, 'unavailable',
      'تعذر تحليل الصمت؛ راجع سلامة مسار الصوت والمرشحات ثم أعد الفحص.');
  }
  if (metrics) {
    const aligned = audioOffset !== null;
    measurements.loudness = {
      scope: aligned ? 'film' : 'stream',
      start: aligned ? 0 : null, end: aligned ? duration : null,
      streamIndex: audio.index, streamDuration,
      analyzedStreamRange: { start: from, end: to },
      coverage: aligned ? mapRange({ start: from, end: to }, audioOffset, duration) : null,
      integratedLUFS: metrics.integratedLUFS, truePeakDBTP: metrics.truePeakDBTP,
      limits: { minLUFS: -18, maxLUFS: -12, peakWarningDBTP: -1.5, clippingDBTP: 0 },
      label: aligned ? 'measured' : 'UNVERIFIED',
      detail: aligned ?
        'قياس كامل الجزء الصوتي الواقع داخل الفيلم؛ لا يحدد موضع الذروة.' :
        'UNVERIFIED: قِيس المسار الكامل؛ وقوعه داخل زمن الفيديو غير متحقق منه.'
    };
    mark('loudness', aligned, aligned ? 'measured' : 'UNVERIFIED',
      measurements.loudness.detail);
    const evidenceExtra = value => ({
      evidence: value,
      ...(aligned ? {} : {
        label: 'UNVERIFIED', scope: 'stream', start: null, end: null
      })
    });
    const lufs = metrics.integratedLUFS;
    const peak = metrics.truePeakDBTP;
    if (lufs === '-Infinity' || lufs < -18 || lufs > -12) {
      add('loudness-range', 'شدة الصوت المتكاملة خارج النطاق من -18 إلى -12 LUFS.',
        null, evidenceExtra({ integratedLUFS: lufs }));
    }
    if (peak !== '-Infinity' && peak >= 0) {
      add('clipping', 'الذروة الحقيقية تبلغ 0 dBTP أو تتجاوزه؛ يوجد دليل على القص.',
        null, { ...evidenceExtra({ truePeakDBTP: peak }), severity: 'error' });
    } else if (peak !== '-Infinity' && peak > -1.5) {
      add('peak-margin', 'الذروة الحقيقية أعلى من هدف -1.5 dBTP.',
        null, evidenceExtra({ truePeakDBTP: peak }));
    }
  }

  let samples = null;
  if (envelopeRun) {
    try {
      samples = readEnvelope(envelopeRun.stdout, sampleRate, streamDuration, windowSamples);
    } catch {
      mark('envelope', false, 'UNVERIFIED',
        'UNVERIFIED: عينات الغلاف أو تغطيتها أو طوابعها الزمنية غير مكتملة.');
    }
  } else {
    mark('envelope', false, 'unavailable',
      'تعذر تحليل غلاف الصوت؛ راجع سلامة مسار الصوت والمرشحات ثم أعد الفحص.');
  }
  if (audioOffset === null) {
    for (const key of ['envelope', 'silence', 'wordSilence', 'alignment']) {
      if ((key === 'envelope' && !envelopeRun) ||
          (key === 'silence' && !levelRun)) continue;
      mark(key, false, 'UNVERIFIED', 'UNVERIFIED: إزاحة الصوت عن الفيديو غير معلومة.');
    }
    return result;
  }
  if (samples) {
    const mapped = samples.flatMap(row => {
      const range = mapRange(row, audioOffset, duration);
      return range ? [{ ...range, rmsDBFS: row.rmsDBFS }] : [];
    });
    if (mapped.length) {
      measurements.envelope = {
        samples: mapped, windowSeconds: windowSamples / sampleRate,
        audioOffset, sampleRate, thresholdDBFS: SILENCE_DB,
        coverage: { start: mapped[0].start, end: mapped.at(-1).end },
        detail: 'غلاف قصير النافذة؛ الطاقة الصوتية لا تثبت وجود كلام.'
      };
      mark('envelope', true, 'measured', 'قِيس الغلاف على ساعة الفيديو ضمن تغطية المسار.');
    } else {
      mark('envelope', false, 'UNVERIFIED', 'UNVERIFIED: لا توجد عينات داخل زمن الفيديو.');
    }
  }
  if (metrics && localSilent !== null && measurements.envelope) {
    const intervals = [];
    for (const quiet of localSilent) {
      const row = mapRange(quiet, audioOffset + from, duration);
      if (!row) continue;
      const previous = intervals.at(-1);
      if (previous && row.start <= previous.end + EPS) {
        intervals[intervals.length - 1] = {
          start: previous.start, end: Math.max(previous.end, row.end)
        };
      } else {
        intervals.push(row);
      }
    }
    const silentSeconds = intervals.reduce((sum, row) => sum + row.end - row.start, 0);
    const ratio = silentSeconds / duration;
    measurements.silence = {
      intervals, silentSeconds, filmRatio: ratio, thresholdDBFS: SILENCE_DB,
      minimumSeconds: WINDOW, audioOffset,
      coverage: { ...measurements.envelope.coverage },
      detail: 'الفترات صمت مقاس فقط؛ الزمن خارج تغطية المسار ليس صمتاً مقاساً.'
    };
    mark('silence', true, 'measured', 'وُضعت فترات الصمت المقاسة على ساعة الفيديو.');
    const coverage = measurements.envelope.coverage;
    const gaps = intervals.filter(row => {
      const insideNarration = wordIntervals?.length
        ? row.start >= wordIntervals[0].start - EPS &&
          row.end <= wordIntervals.at(-1).end + EPS
        : row.start > coverage.start + EPS && row.end < coverage.end - EPS;
      return insideNarration &&
        row.end - row.start > MIN_NARRATION_GAP_SECONDS + EPS;
    });
    for (const row of gaps) {
      add('extended-silence',
        `صمت مقاس داخل السرد من ${row.start.toFixed(2)} إلى ` +
        `${row.end.toFixed(2)} ثانية؛ الحد ${MIN_NARRATION_GAP_SECONDS} ثانية.`,
        row, {
          evidence: {
            filmSilentRatio: ratio, gapSeconds: row.end - row.start
          }
        });
    }
    if (ratio > MAX_FILM_SILENCE_RATIO + EPS && gaps.length === 0) {
      add('extended-silence',
        `يشغل الصمت المقاس ${(100 * ratio).toFixed(1)}% من الفيلم؛ ` +
        `الحد ${100 * MAX_FILM_SILENCE_RATIO}%.`,
        intervals.length === 1 ? intervals[0] : null, {
          evidence: { filmSilentRatio: ratio, silentSeconds }
        });
    }
  } else if (!measurements.envelope && localSilent !== null) {
    mark('silence', false, 'UNVERIFIED',
      'UNVERIFIED: لم تتأكد تغطية العينات اللازمة لوضع الصمت على ساعة الفيديو.');
  }
  if (wordIntervals && measurements.envelope && measurements.silence) {
    const coverage = measurements.envelope.coverage;
    if (wordIntervals.some(row =>
      row.start < coverage.start - EPS || row.end > coverage.end + EPS)) {
      mark('wordSilence', false, 'UNVERIFIED',
        'UNVERIFIED: بعض الكلمات خارج تغطية الصوت المقاسة.');
    } else {
      const comparisons = wordIntervals.map(row => {
        const silentSeconds = measurements.silence.intervals
          .reduce((sum, quiet) => sum + overlap(row, quiet), 0);
        return {
          index: row.index, start: row.start, end: row.end,
          silentRatio: Math.min(1, silentSeconds / (row.end - row.start))
        };
      });
      measurements.wordSilence = { comparisons, label: 'ESTIMATE' };
      mark('wordSilence', true, 'measured', 'قورنت أزمنة الكلمات بالصمت المقاس فقط.');
      for (const row of comparisons) {
        if (row.silentRatio > 0.5) {
          add('word-over-silence',
            'ESTIMATE: معظم زمن كلمة يقع فوق صمت مقاس؛ خلل تزامن محتمل.',
            row, { label: 'ESTIMATE', evidence: { silentRatio: row.silentRatio } });
        }
      }
    }
  }
  if (wordIntervals && measurements.envelope) {
    const alignment = envelopeAlignment(
      wordIntervals, measurements.envelope.samples, duration
    );
    measurements.alignment = alignment;
    mark('alignment', alignment.label === 'ESTIMATE', alignment.label, alignment.detail);
  }
  return result;
}

module.exports = { collectAudio };

