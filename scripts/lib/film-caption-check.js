'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateCaptions } = require('./mf-page-kit');
const { tokensOf, stream, compare } = require('./narration-compare');

const FINAL_ASR = Symbol('final-file-asr');
const TOLERANCE = Object.freeze({ seconds: 0.3, label: 'ESTIMATE' });
const EPSILON = 0.000001;
const round = value => Number(value.toFixed(6));

function problem(code, message, locations = []) {
  return Object.assign(new Error(message), { code, locations });
}

function assertLocalPath(file) {
  if (typeof file !== 'string' || !file.trim() ||
      (/^(?:\\\\|\/\/)/u.test(file) && !/^\\\\\?\\[a-z]:\\/iu.test(file))) {
    throw new Error('يلزم مسار ملف محلي');
  }
}

function revision(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String).join(':');
}

function fingerprint(file) {
  assertLocalPath(file);
  const resolved = fs.realpathSync.native(path.resolve(file));
  assertLocalPath(resolved);
  const fd = fs.openSync(resolved, 'r');
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    if (!before.isFile()) throw new Error('يلزم ملف فيديو عادي');
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.alloc(65536);
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, count));
    }
    const after = fs.fstatSync(fd, { bigint: true });
    const current = fs.statSync(resolved, { bigint: true });
    if (revision(before) !== revision(after) || revision(after) !== revision(current)) {
      throw new Error('تغيّر الفيديو أثناء قراءته');
    }
    return Object.freeze({
      path: resolved, sha256: hash.digest('hex'), revision: revision(after),
    });
  } finally {
    fs.closeSync(fd);
  }
}

function sameFile(left, right) {
  const name = value => process.platform === 'win32' ? value.toLowerCase() : value;
  return name(left.path) === name(right.path) &&
    left.sha256 === right.sha256 && left.revision === right.revision;
}

// Immutable evidence only: no cache, lock, registry or replacement write.
// Call after the last mix and share the returned object with both consumers.
function transcribeFinalFile(finalFile, { lang = 'auto', out } = {}) {
  const before = fingerprint(finalFile);
  // States/transitions: allocated -> published -> retained; failure -> removed.
  // A crash or cleanup failure can leave an abandoned attempt, never reused.
  // Preconditions: fingerprinted local media; only omitted out is owned here.
  // Postconditions: evidence requires a valid result and unchanged media.
  // Invariants: exclusive publication; earlier files and explicit out stay untouched.
  // Completion retains success or removes this attempt; cleanup failures are reported.
  const attempt = out === undefined
    ? fs.mkdtempSync(path.join(path.dirname(before.path), '.final-asr-'))
    : null;
  try {
    const result = require('../transcribe').transcribe(before.path, {
      lang, out: attempt ? path.join(attempt, 'transcript.srt') : out, format: 'srt',
    });
    const after = fingerprint(finalFile);
    if (!sameFile(before, after)) {
      throw new Error('تغيّر الفيديو أثناء التفريغ؛ أعد التفريغ بعد آخر مزج');
    }
    if (!result || typeof result.text !== 'string' ||
        typeof result.dest !== 'string' || !result.dest.trim() ||
        !Array.isArray(result.segments)) {
      throw new Error('لم يُرجع التفريغ ملف SRT ومقاطع زمنية صالحة');
    }
    const segments = Object.freeze(Array.from(result.segments, segment => Object.freeze({
      start: segment?.start, end: segment?.end, text: segment?.text,
    })));
    const evidence = {
      dest: result.dest, text: result.text, segments,
      spokenText: segments.map(segment => segment.text ?? '').join(' '),
      finalFile: before,
    };
    Object.defineProperty(evidence, FINAL_ASR, { value: evidence });
    return Object.freeze(evidence);
  } catch (error) {
    if (attempt) {
      try {
        fs.rmSync(attempt, { recursive: true, force: true });
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'فشل التفريغ وتعذر تنظيف محاولته', { cause: error });
      }
    }
    throw error;
  }
}

function validateOverrides(body, depth = 0) {
  if (depth > 16) throw problem('unsupported-override', 'وسم ASS متداخل أكثر من اللازم');
  const numeric = value => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value) &&
    Number.isFinite(Number(value));
  const keys = [];
  let boundary = false;
  let rest = body.trim();
  while (rest) {
    const match = rest.match(/^\\(alpha|xbord|ybord|xshad|yshad|fscx|fscy|iclip|clip|move|fade|fad|pos|org|blur|bord|shad|frx|fry|frz|fsp|pbo|fax|fay|[1-4][ca]|fn|fs|fe|fr|kf|ko|kt|an|be|r|c|b|i|u|s|a|q|k|p|t)/iu);
    if (!match) throw problem('unsupported-override', 'وسم ASS غير مدعوم؛ يلزم فحصه');
    const tag = match[1].toLowerCase();
    rest = rest.slice(match[0].length);
    if (['pos', 'move', 'org', 'fad', 'fade', 'clip', 'iclip', 't'].includes(tag)) {
      if (!rest.startsWith('(')) throw problem('invalid-override', 'وسم ASS غير صالح');
      let level = 0;
      let end = -1;
      for (let index = 0; index < rest.length; index++) {
        if (rest[index] === '(') level++;
        else if (rest[index] === ')' && --level === 0) { end = index; break; }
      }
      if (end < 0) throw problem('invalid-override', 'قوس ASS غير مغلق');
      const argument = rest.slice(1, end);
      rest = rest.slice(end + 1).trim();
      if (tag === 't') {
        const slash = argument.indexOf('\\');
        const prefix = argument.slice(0, slash).trim();
        if (slash < 0 || !/^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*,\s*){0,3}$/u.test(prefix)) {
          throw problem('invalid-override', 'تحويل ASS غير صالح');
        }
        validateOverrides(argument.slice(slash), depth + 1);
      } else {
        const values = argument.split(',').map(value => value.trim());
        const lengths = { pos: [2], org: [2], move: [4, 6], fad: [2], fade: [7], clip: [4], iclip: [4] };
        const rectangle = lengths[tag].includes(values.length) && values.every(numeric);
        const vector = ['clip', 'iclip'].includes(tag) &&
          /^(?:\d+\s*,\s*)?[mn]\s+[0-9\s.+\-mlbnspc]+$/iu.test(argument);
        if (!rectangle && !vector) {
          throw problem('unsupported-override', 'وسم ASS يحتاج مراجعة؛ لا يمكن تفسيره كنص');
        }
      }
      continue;
    }
    const slash = rest.indexOf('\\');
    const argument = (slash < 0 ? rest : rest.slice(0, slash)).trim();
    rest = slash < 0 ? '' : rest.slice(slash);
    if (/^(?:[1-4]?[ca]|alpha)$/u.test(tag)) {
      if (!/^(?:&H[0-9a-f]{1,8}&?)?$/iu.test(argument)) {
        throw problem('invalid-override', 'لون ASS غير صالح');
      }
    } else if (!['fn', 'r'].includes(tag)) {
      if ((argument && !numeric(argument)) || (tag === 'p' && Number(argument) !== 0)) {
        throw problem('unsupported-override', 'رسم ASS أو قيمته غير مدعومين كتعليق');
      }
    }
    if (tag === 'r' || /^(?:[1-4]?[ca]|alpha|b|i|u|s|k|kf|ko|kt)$/u.test(tag)) {
      boundary = true;
      if (tag !== 'r' && argument) keys.push(`${tag}:${argument.toLowerCase()}`);
    }
  }
  return { boundary, keys };
}

function assText(raw) {
  let text = '';
  const marks = [];
  for (let index = 0; index < raw.length;) {
    if (raw[index] === '{') {
      const end = raw.indexOf('}', index + 1);
      if (end < 0 || raw.slice(index + 1, end).includes('{')) {
        throw problem('invalid-override', 'قوس ASS غير صالح');
      }
      const body = raw.slice(index + 1, end).trim();
      if (body.startsWith('\\')) {
        const mark = validateOverrides(body);
        if (mark.boundary) marks.push({ offset: text.length, keys: mark.keys });
      }
      // ASS also uses brace blocks without commands as non-displayed comments.
      index = end + 1;
    } else if (raw[index] === '}') {
      throw problem('invalid-override', 'قوس ASS غير صالح');
    } else if (raw[index] === '\\' && /[Nnh]/u.test(raw[index + 1] || '')) {
      text += ' ';
      index += 2;
    } else {
      text += raw[index++];
    }
  }
  const fullTokens = tokensOf(text);
  const keyCounts = new Map();
  for (const mark of marks) {
    for (const key of mark.keys) keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
  }
  const highlights = marks.flatMap((mark, index) => {
    const end = marks[index + 1]?.offset ?? text.length;
    const before = tokensOf(text.slice(0, mark.offset));
    const selected = tokensOf(text.slice(mark.offset, end));
    const after = tokensOf(text.slice(end));
    if (selected.length !== 1 ||
        JSON.stringify([...before, ...selected, ...after]) !== JSON.stringify(fullTokens)) return [];
    return mark.keys.filter(key => keyCounts.get(key) === 1)
      .map(key => ({ key, index: before.length }));
  });
  return { text, highlights };
}

function timeValue(value, ass = false) {
  const match = value.trim().match(ass
    ? /^(\d+):(\d{2}):(\d{2})\.(\d{2})$/u
    : /^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})$/u);
  if (!match || Number(match[2]) >= 60 || Number(match[3]) >= 60) return null;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 +
    Number(match[3]) + Number(match[4].padEnd(3, '0')) / 1000;
  return Number.isFinite(seconds) ? Number(seconds.toFixed(3)) : null;
}

function displayKey(row) {
  return row.text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

function canonicalAssRows(rows) {
  const cues = [];
  let pending = [];
  let tracks = [];
  function emit(row) {
    const previous = cues.at(-1);
    if (previous && displayKey(previous) === displayKey(row) &&
        previous.start === row.start && previous.end === row.end) {
      cues[cues.length - 1] = {
        ...previous, rowIds: [...previous.rowIds, ...row.rowIds],
        locations: [...previous.locations, ...row.locations],
      };
    } else {
      if (previous && row.start < previous.end - EPSILON) {
        throw problem('overlapping-cues', 'تعليقات متداخلة؛ يلزم فحصها', [
          ...previous.locations, ...row.locations,
        ]);
      }
      cues.push(row);
    }
  }
  function flush() {
    if (pending.length > 1 && tracks.some(track => track.moved)) {
      emit({
        ...pending[0],
        end: Math.max(...pending.map(row => row.end)),
        rowIds: pending.flatMap(row => row.rowIds),
        locations: pending.flatMap(row => row.locations),
      });
    } else {
      pending.forEach(emit);
    }
    pending = [];
    tracks = [];
  }
  for (const row of rows) {
    const previous = pending.at(-1);
    const contiguous = previous && row.start <= previous.end + EPSILON;
    const nextTracks = previous && contiguous && displayKey(previous) === displayKey(row)
      ? tracks.flatMap(track => row.highlights
        .filter(mark => mark.key === track.key && mark.index >= track.index)
        .map(mark => ({ ...mark, moved: track.moved || mark.index > track.index })))
      : [];
    if (!nextTracks.length) {
      flush();
      pending = [row];
      tracks = row.highlights.map(mark => ({ ...mark, moved: false }));
    } else {
      pending.push(row);
      tracks = nextTracks;
    }
  }
  flush();
  return cues;
}

function assRows(input, file, forDwell = false) {
  if (typeof input !== 'string') throw problem('invalid-captions', 'يلزم نص ASS');
  let events = false;
  let fields;
  const rows = [];
  input.replace(/^\uFEFF/u, '').split(/\r\n|\n|\r/u).forEach((line, index) => {
    const location = { path: file, line: index + 1, field: 'Text' };
    if (/^\s*\[.*\]\s*$/u.test(line)) {
      events = line.trim().toLowerCase() === '[events]';
      fields = undefined;
      return;
    }
    if (!events) return;
    if (/^\s*Format\s*:/iu.test(line)) {
      fields = line.replace(/^\s*Format\s*:/iu, '').split(',').map(field => field.trim().toLowerCase());
      if (!['start', 'end', 'text'].every(field => fields.includes(field)) ||
          fields.at(-1) !== 'text' || new Set(fields).size !== fields.length) {
        throw problem('unsupported-format', 'تنسيق حقول ASS غير مدعوم', [location]);
      }
      return;
    }
    if (!/^\s*Dialogue\s*:/iu.test(line)) {
      if (forDwell && line.trim() && !/^\s*(?:;|Comment\s*:)/iu.test(line)) {
        throw problem('unsupported-event', 'سطر أحداث ASS ناقص أو غير مدعوم.', [location]);
      }
      return;
    }
    if (!fields) throw problem('unsupported-format', 'حقول ASS غير معلنة', [location]);
    const columns = line.replace(/^\s*Dialogue\s*:\s*/iu, '').split(',');
    if (columns.length < fields.length) throw problem('invalid-cue', 'صف ASS ناقص', [location]);
    const values = [...columns.slice(0, fields.length - 1), columns.slice(fields.length - 1).join(',')];
    const start = timeValue(values[fields.indexOf('start')], true);
    const end = timeValue(values[fields.indexOf('end')], true);
    if (start === null || end === null || end <= start) {
      throw problem('invalid-cue', 'توقيت ASS غير صالح', [location]);
    }
    let displayed;
    try { displayed = assText(values.at(-1)); }
    catch (error) { error.locations = [location]; throw error; }
    const empty = forDwell
      ? !displayed.text.replace(/[\s\p{Cc}\p{Cf}]/gu, '')
      : !tokensOf(displayed.text).length;
    if (empty) throw problem('empty-cue', 'تعليق ASS فارغ', [location]);
    const id = `ass:${index + 1}`;
    rows.push({ id, start, end, ...displayed, rowIds: [id], locations: [location] });
  });
  rows.sort((a, b) => a.start - b.start || a.locations[0].line - b.locations[0].line);
  return rows;
}

function parseAss(input, file) {
  const rows = assRows(input, file);
  return { cues: canonicalAssRows(rows), rawCues: rows.length };
}

function parseCaptionAss(input, file) {
  const rows = assRows(input, file, true);
  const allowedFields = new Set([
    'layer', 'start', 'end', 'style', 'name',
    'marginl', 'marginr', 'marginv', 'effect', 'text',
  ]);
  let section = '';
  let fields;
  input.replace(/^\uFEFF/u, '').split(/\r\n|\n|\r/u).forEach((line, index) => {
    const location = { path: file, line: index + 1 };
    if (/^\s*\[.*\]\s*$/u.test(line)) {
      section = line.trim().toLowerCase();
      fields = undefined;
      return;
    }
    if (section === '[script info]' && /^\s*Timer\s*:/iu.test(line)) {
      const value = line.replace(/^\s*Timer\s*:/iu, '').trim();
      if (!/^\d+(?:\.\d+)?$/u.test(value) || Number(value) !== 100) {
        throw problem('unsupported-timer', 'تغيير سرعة ASS غير مدعوم.', [location]);
      }
    }
    if (section !== '[events]') {
      if (/^\s*Dialogue\s*:/iu.test(line)) {
        throw problem('unsupported-event', 'حوار ASS خارج قسم الأحداث.', [location]);
      }
      return;
    }
    if (/^\s*Format\s*:/iu.test(line)) {
      fields = line.replace(/^\s*Format\s*:/iu, '')
        .split(',').map(field => field.trim().toLowerCase());
      if (fields.some(field => !allowedFields.has(field))) {
        throw problem('unsupported-format', 'حقول أحداث ASS غير مدعومة.', [location]);
      }
    } else if (/^\s*Dialogue\s*:/iu.test(line) && fields?.includes('effect')) {
      const values = line.replace(/^\s*Dialogue\s*:\s*/iu, '').split(',');
      if (values[fields.indexOf('effect')].trim()) {
        throw problem('unsupported-effect', 'مؤثر أحداث ASS غير مدعوم.', [
          { ...location, field: 'Effect' },
        ]);
      }
    }
  });
  return rows.map(({ id, start, end, text, locations }) => ({
    id, start, end, text, locations,
  }));
}

function parseCaptionKit(input, file) {
  const rows = kitRows(input, file, true);
  return {
    cues: rows.map(({ id, start, end, text, locations }) => ({
      id, start, end, text, locations,
    })),
    wordTimings: rows.map((cue, index) => ({
      cueId: cue.id,
      words: cue.words.map((word, wordIndex) => ({
        ...word,
        locations: [{ path: file, pointer: `/${index}/words/${wordIndex}` }],
      })),
    })),
  };
}

function measureCaptionRows(rows, pictureDuration) {
  if (!Array.isArray(rows) || !rows.length ||
      !Number.isFinite(pictureDuration) || pictureDuration <= 0) {
    throw problem('invalid-dwell-input', 'مدخلات مدة القراءة غير صالحة.');
  }
  const ordered = Array.from(rows);
  for (const row of ordered) {
    if (!row || !Number.isFinite(row.start) || !Number.isFinite(row.end) ||
        row.start < 0 || row.end <= row.start || typeof row.text !== 'string' ||
        !row.text.replace(/[\s\p{Cc}\p{Cf}]/gu, '') ||
        !Array.isArray(row.locations) || !row.locations.length ||
        Array.from(row.locations).some(location =>
          !location || typeof location !== 'object' || Array.isArray(location))) {
      throw problem('invalid-cue', 'التعليق أو توقيته غير صالح.', row?.locations || []);
    }
  }
  ordered.sort((left, right) => left.start - right.start);
  const occurrences = [];
  for (const row of ordered) {
    const text = row.text.replace(/\s+/gu, ' ').trim();
    const previous = occurrences.at(-1);
    if (previous && row.start < previous.end && text !== previous.text) {
      throw problem('overlapping-cues', 'توجد نصوص مختلفة متداخلة؛ مدة القراءة غير قابلة للقياس.', [
        ...previous.locations, ...row.locations,
      ]);
    }
    // Exact endpoints keep every genuine gap as a separate occurrence.
    if (previous && text === previous.text && row.start <= previous.end) {
      occurrences[occurrences.length - 1] = {
        ...previous, end: Math.max(previous.end, row.end),
        locations: [...previous.locations, ...row.locations],
      };
    } else {
      occurrences.push({ text, start: row.start, end: row.end, locations: row.locations });
    }
  }
  const segmenter = new Intl.Segmenter('ar', { granularity: 'grapheme' });
  const shortOccurrences = [];
  for (const occurrence of occurrences) {
    const start = Math.max(0, Math.min(pictureDuration, occurrence.start));
    const end = Math.max(start, Math.min(pictureDuration, occurrence.end));
    const graphemes = Array.from(segmenter.segment(occurrence.text))
      .filter(({ segment }) => !/^[\p{Cc}\p{Cf}]+$/u.test(segment)).length;
    const availableSeconds = end - start;
    const requiredSeconds = Math.max(0.8, graphemes / 17);
    // Permit floating-point roundoff at equality, not a timing tolerance.
    const roundoff = 4 * Number.EPSILON * Math.max(1, start, end, requiredSeconds);
    if (availableSeconds + roundoff < requiredSeconds) {
      shortOccurrences.push({
        text: occurrence.text,
        sourceLines: occurrence.locations.map(location => location.line)
          .filter(Number.isSafeInteger).sort((a, b) => a - b),
        locations: occurrence.locations,
        start, end, graphemes, availableSeconds, requiredSeconds,
      });
    }
  }
  return { occurrences, shortOccurrences };
}

function measureCaptionDwell(options = {}) {
  const settings = options && typeof options === 'object' && !Array.isArray(options)
    ? options : null;
  const file = typeof settings?.captionPath === 'string' && settings.captionPath.trim()
    ? settings.captionPath : 'captions.ass';
  const pictureDuration = settings?.pictureDuration;
  const limitation = 'مطابقة الملف الجانبي للتعليقات المحروقة UNVERIFIED.';
  const rule = 'الحد ESTIMATE: الأكبر من 0.8 ث وعدد العناقيد الكتابية ÷ 17.';
  const base = {
    thresholdLabel: 'ESTIMATE', minimumSeconds: 0.8, graphemesPerSecond: 17,
    pictureDuration: Number.isFinite(pictureDuration) && pictureDuration > 0
      ? pictureDuration : null,
    correspondence: 'UNVERIFIED',
  };
  const unavailable = (status, reason, locations = [{ path: file }]) => {
    const detail = `${status === 'WARN' ? 'UNVERIFIED: ' : ''}${reason} ${rule} ${limitation}`;
    return {
      status, detail,
      data: {
        ...base, available: false, totalOccurrences: null,
        shortOccurrences: null, locations,
      },
      warnings: status === 'WARN' ? [detail] : [],
    };
  };
  if (!settings) return unavailable('WARN', 'خيارات قياس مدة القراءة غير صالحة.');
  if (settings.captions === undefined) {
    return unavailable('SKIP', `ملف التعليقات الجانبي مفقود: ${file}.`);
  }
  if (settings.captionPath !== undefined &&
      (typeof settings.captionPath !== 'string' || !settings.captionPath.trim())) {
    return unavailable('WARN', 'مسار مصدر التعليقات غير صالح.');
  }
  if (settings.format !== undefined && settings.format !== 'ass') {
    return unavailable('WARN', 'صيغة التعليقات غير مدعومة لقياس مدة القراءة.');
  }
  if (!Number.isFinite(pictureDuration) || pictureDuration <= 0) {
    return unavailable('WARN', 'نهاية الصورة غير متاحة أو غير صالحة.');
  }

  try {
    if (typeof settings.captions !== 'string') {
      throw problem('invalid-captions', 'يلزم نص ASS قابل للقراءة.');
    }
    // Validate supported display semantics before measuring visible rows.
    const rows = parseCaptionAss(settings.captions, file);
    if (!rows.length) throw problem('empty-cues', 'ملف التعليقات فارغ أو بلا مقاطع قابلة للقياس.');
    const { occurrences, shortOccurrences } = measureCaptionRows(rows, pictureDuration);
    const fix = 'أعد توزيع النص بين المجموعات المجاورة ضمن حدود التخطيط الحالية، ' +
      'أو أبطئ السرد محلياً مع الحفاظ على التزامن.';
    const warnings = shortOccurrences.map(occurrence =>
      `ESTIMATE: ${file}، الأسطر ${occurrence.sourceLines.join('، ')}، «${occurrence.text}»؛ ` +
      `${occurrence.start}–${occurrence.end} ث؛ المتاح ${occurrence.availableSeconds.toFixed(3)} ث، ` +
      `المطلوب ${occurrence.requiredSeconds.toFixed(3)} ث. ${fix} ${limitation}`);
    return {
      status: warnings.length ? 'WARN' : 'PASS',
      detail: `ESTIMATE: ${shortOccurrences.length} من ${occurrences.length} مرات ظهور ` +
        `أقصر من مدة القراءة المقدرة. ${rule} ${limitation}`,
      data: {
        ...base, available: true,
        totalOccurrences: occurrences.length, shortOccurrences,
      },
      warnings,
    };
  } catch (error) {
    return unavailable('WARN',
      error.code ? error.message : 'تعذّر قياس نص التعليقات أو عدّ عناقيده الكتابية.',
      error.locations || [{ path: file }]);
  }
}

function kitRows(input, file, forDisplay = false) {
  let captions = input;
  if (typeof input === 'string') {
    try { captions = JSON.parse(input); }
    catch { throw problem('invalid-captions', 'ملف التعليقات ليس JSON صالحاً', [{ path: file }]); }
  }
  if (!Array.isArray(captions)) throw problem('invalid-captions', 'يلزم مصفوفة تعليقات', [{ path: file }]);
  const ids = new Set();
  let previousEnd = 0;
  return Array.from(captions, (cue, index) => {
    const locations = [{ path: file, pointer: `/${index}` }];
    let checked;
    try {
      if (!cue || !Array.isArray(cue.words) || Array.from(cue.words).some(word => !word)) {
        throw new Error('تعليق ناقص');
      }
      checked = validateCaptions([cue])[0];
      if (checked.start < previousEnd) throw new Error('تداخل');
    } catch {
      throw problem('invalid-cue', 'توقيت التعليق أو كلماته غير صالح', locations);
    }
    previousEnd = checked.end;
    if (cue.id !== undefined && typeof cue.id !== 'string' && !Number.isSafeInteger(cue.id)) {
      throw problem('invalid-cue-id', 'معرّف التعليق غير صالح', locations);
    }
    const id = cue.id === undefined ? `kit:${index + 1}` : String(cue.id);
    if (!id.trim() || /[\x00-\x1f\x7f]/u.test(id) || ids.has(id)) {
      throw problem('invalid-cue-id', 'معرّف التعليق فارغ أو مكرر', locations);
    }
    ids.add(id);
    const text = checked.words.map(word => word.text).join(' ');
    if (!forDisplay && !tokensOf(text).length) {
      throw problem('empty-cue', 'التعليق فارغ', locations);
    }
    return {
      id, start: checked.start, end: checked.end, text, locations,
      rowIds: [id], words: checked.words,
    };
  });
}

function parseKit(input, file) {
  const cues = kitRows(input, file).map(({ words, ...cue }) => cue);
  return { cues, rawCues: cues.length };
}

function narrationUnits(text, file) {
  const units = [];
  text.split(/\r\n|\n|\r/u).forEach((line, index) => {
    let cursor = 0;
    const append = (sentence, complete) => {
      if (tokensOf(sentence).length) units.push({
        id: `narration:${units.length + 1}`, text: sentence.trim(), complete,
        locations: [{ path: file, line: index + 1 }],
      });
    };
    for (const match of line.matchAll(/[.!?؟]["'»”)\]]*(?=\s|$)/gu)) {
      const end = match.index + match[0].length;
      append(line.slice(cursor, end), true);
      cursor = end;
    }
    append(line.slice(cursor), false);
  });
  return units;
}

const SI_BASE_UNITS = Object.freeze([
  's', 'm', 'g', 'A', 'K', 'mol', 'cd', 'Hz', 'N', 'Pa', 'J', 'W',
  'C', 'V', 'F', 'Ω', 'S', 'Wb', 'T', 'H', 'lm', 'lx', 'Bq', 'Gy',
  'Sv', 'kat', 'l', 'rad', 'sr',
]);
const SI_PREFIXES = Object.freeze([
  'Y', 'Z', 'E', 'P', 'T', 'G', 'M', 'k', 'h', 'da', 'd', 'c', 'm',
  'µ', 'μ', 'n', 'p', 'f', 'a', 'z', 'y',
]);
const SI_ATOMS = new Set(SI_BASE_UNITS);
for (const base of SI_BASE_UNITS) {
  for (const prefix of SI_PREFIXES) SI_ATOMS.add(`${prefix}${base}`);
}
SI_ATOMS.add('kg');

function normalizeUnitAtom(symbol) {
  return symbol.normalize('NFKC').replace(/μ/gu, 'µ').toLowerCase();
}

const SI_ATOM_KEYS = new Set(Array.from(SI_ATOMS, normalizeUnitAtom));

function normalizeUnitKey(symbol) {
  return symbol.normalize('NFKC')
    .replace(/μ/gu, 'µ')
    .replace(/\s+/gu, '')
    .toLowerCase();
}

function unitParts(symbol) {
  return symbol.normalize('NFKC')
    .replace(/μ/gu, 'µ')
    .split(/[/*·⋅]/u)
    .map(part => part.trim())
    .filter(Boolean);
}

function unitAtomParts(symbol) {
  return unitParts(symbol).map(part => {
    const match = part.match(/^([A-Za-zµΩ]+)(?:\^?([+-]?\d+))?$/u);
    return match ? { atom: match[1], exponent: match[2] || '' } : null;
  });
}

function isKnownUnitKey(symbol) {
  const parts = unitAtomParts(symbol);
  return parts.length > 0 && parts.every(part =>
    part && SI_ATOM_KEYS.has(normalizeUnitAtom(part.atom)));
}

function isRecognizedUnit(symbol) {
  const parts = unitAtomParts(symbol);
  return parts.length > 0 && parts.every(part =>
    part && SI_ATOMS.has(part.atom));
}

const quantityPattern = /((?:[\d٠-٩۰-۹]+(?:[.,٬٫][\d٠-٩۰-۹]+)*|[.,٫][\d٠-٩۰-۹]+))\s*([A-Za-zµμΩ]+[0-9⁰¹²³⁴⁵⁶⁷⁸⁹+-]*(?:(?:\s*[/*·⋅]\s*)[A-Za-zµμΩ]+[0-9⁰¹²³⁴⁵⁶⁷⁸⁹+-]*)*)/gu;

function quantityKey(value) {
  return tokensOf(value).join('');
}

function authoredQuantityOccurrences(sources) {
  let text = '';
  const spans = [];
  for (const source of sources) {
    if (text) text += ' ';
    const start = text.length;
    text += source.text;
    spans.push({ start, end: text.length, locations: source.locations || [] });
  }

  const occurrences = [];
  for (const match of text.matchAll(quantityPattern)) {
    const symbol = match[2];
    const key = normalizeUnitKey(symbol);
    if (!isKnownUnitKey(key)) continue;
    const start = match.index;
    const end = start + match[0].length;
    const locations = spans
      .filter(span => span.start < end && span.end > start)
      .flatMap(span => span.locations);
    occurrences.push({
      quantity: quantityKey(match[1]),
      symbol,
      key,
      recognized: isRecognizedUnit(symbol),
      locations,
    });
  }
  return occurrences;
}

function authoredUnitComparison(narrationText, narrationFile, captionRows) {
  const narrationSources = narrationText.split(/\r\n|\n|\r/u).map((text, index) => ({
    text,
    locations: [{ path: narrationFile, line: index + 1 }],
  }));
  const captionSources = captionRows.map(row => ({
    text: row.text,
    locations: row.locations,
  }));
  const expected = authoredQuantityOccurrences(narrationSources);
  const actual = authoredQuantityOccurrences(captionSources);
  const available = new Map();

  for (const occurrence of actual) {
    const key = `${occurrence.quantity}\u0000${occurrence.key}`;
    if (!available.has(key)) available.set(key, []);
    available.get(key).push(occurrence);
  }

  const failures = [];
  const ambiguous = [];
  for (const occurrence of expected) {
    const key = `${occurrence.quantity}\u0000${occurrence.key}`;
    const candidates = available.get(key);
    if (!candidates?.length) continue;
    const candidate = candidates.shift();
    if (candidate.symbol === occurrence.symbol) continue;

    const details = {
      expectedSymbol: occurrence.symbol,
      actualSymbol: candidate.symbol,
      quantity: occurrence.quantity,
      expectedLocations: occurrence.locations,
      locations: candidate.locations,
    };

    if (occurrence.recognized && candidate.recognized) {
      failures.push({
        ...details,
        instruction: `استبدل «${candidate.symbol}» بـ «${occurrence.symbol}» حرفياً كما في السرد.`,
      });
    } else {
      ambiguous.push(details);
    }
  }

  return { failures, ambiguous };
}

function heardUnits(transcription) {
  const normalized = transcription.text.replace(/^\uFEFF/u, '').replace(/\r\n|\r/gu, '\n').trim();
  const blocks = normalized ? normalized.split(/\n\s*\n/u) : [];
  if (blocks.length !== transcription.segments.length) {
    throw problem('invalid-transcription-segment', 'نص SRT لا يطابق مقاطع التفريغ', [
      { path: transcription.dest },
    ]);
  }
  let previousEnd = 0;
  return Array.from(transcription.segments, (segment, index) => {
    const locations = [{ path: transcription.dest, segment: index + 1 }];
    const lines = blocks[index].split('\n').map(line => line.trim()).filter(Boolean);
    const timeIndex = lines[0]?.includes('-->') ? 0 : 1;
    const match = lines[timeIndex]?.match(/^(\S+)\s*-->\s*(\S+)\s*$/u);
    const start = match ? timeValue(match[1]) : null;
    const end = match ? timeValue(match[2]) : null;
    const text = lines.slice(timeIndex + 1).join('\n');
    if ((timeIndex === 1 && !/^\d+$/u.test(lines[0] || '')) ||
        start === null || end === null || start < previousEnd || end <= start ||
        !segment || segment.start !== start || segment.end !== end ||
        typeof segment.text !== 'string' || segment.text !== text || !tokensOf(text).length) {
      throw problem('invalid-transcription-segment', 'مقطع التفريغ فارغ أو توقيته غير صالح', locations);
    }
    previousEnd = end;
    return { start, end, text, id: `asr:${index + 1}`, locations };
  });
}

function union(intervals) {
  const merged = [];
  for (const interval of intervals.map(({ start, end }) => ({ start, end })).sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous && interval.start <= previous.end) previous.end = Math.max(previous.end, interval.end);
    else merged.push(interval);
  }
  return merged;
}

function intersectionSeconds(a, b) {
  return a.reduce((sum, left) => sum + b.reduce((part, right) =>
    part + Math.max(0, Math.min(left.end, right.end) - Math.max(left.start, right.start)), 0), 0);
}

function mapped(unit, mapping) {
  const indexes = [];
  for (let index = unit.first; index <= unit.last; index++) {
    const target = mapping.get(index);
    if (target === undefined || (indexes.length && target !== indexes.at(-1) + 1)) return null;
    indexes.push(target);
  }
  return indexes;
}

function boundary(source, index, end) {
  const unit = source.units[source.tokens[index].unitIndex];
  return index === (end ? unit.last : unit.first)
    ? [end ? unit.end : unit.start, end ? unit.end : unit.start]
    : [unit.start, unit.end];
}

function offsets(captionStart, captionEnd, speechStart, speechEnd, complete = true) {
  const startRange = [round(captionStart[0] - speechStart[1]), round(captionStart[1] - speechStart[0])];
  const endRange = [round(captionEnd[0] - speechEnd[1]), round(captionEnd[1] - speechEnd[0])];
  const exactStart = startRange[0] === startRange[1];
  const exactEnd = endRange[0] === endRange[1];
  const measurable = complete && exactStart && exactEnd;
  const withinTolerance = measurable
    ? Math.abs(startRange[0]) <= TOLERANCE.seconds + EPSILON &&
      Math.abs(endRange[0]) <= TOLERANCE.seconds + EPSILON
    : null;
  return {
    status: measurable ? (withinTolerance ? 'PASS' : 'FAIL') : 'REVIEW',
    label: 'ESTIMATE', precision: exactStart && exactEnd ? 'segment-boundary' : 'segment-interior',
    startOffsetSeconds: exactStart ? startRange[0] : null,
    endOffsetSeconds: exactEnd ? endRange[0] : null,
    startOffsetRangeSeconds: startRange, endOffsetRangeSeconds: endRange,
    asrBoundaryErrorSeconds: null, withinTolerance,
  };
}

function coverage(captions, speech, comparison, narrationComparison) {
  const speechIntervals = union(speech.units), captionIntervals = union(captions.units);
  const uncovered = [];
  for (const interval of speechIntervals) {
    let cursor = interval.start;
    for (const cue of captionIntervals) {
      if (cue.end <= cursor || cue.start >= interval.end) continue;
      if (cue.start > cursor) uncovered.push({ start: cursor, end: cue.start });
      cursor = Math.max(cursor, Math.min(interval.end, cue.end));
    }
    if (cursor < interval.end) uncovered.push({ start: cursor, end: interval.end });
  }
  const speechSeconds = speechIntervals.reduce((sum, item) => sum + item.end - item.start, 0);
  const overlap = intersectionSeconds(speechIntervals, captionIntervals);
  const mapping = new Map(comparison.pairs.map(([heard, caption]) => [caption, heard]));
  return {
    contentFraction: comparison.matchedTokens / speech.tokens.length,
    narrationFraction: narrationComparison.matchedTokens / narrationComparison.expectedTokens,
    speechSeconds: round(speechSeconds), captionOverlapSeconds: round(overlap),
    intervalFraction: overlap / speechSeconds, intervalEvidence: 'ESTIMATE',
    uncoveredSpeechIntervals: uncovered.map(interval => ({
      start: round(interval.start), end: round(interval.end),
      segmentIds: speech.units.filter(unit => unit.start < interval.end && unit.end > interval.start).map(unit => unit.id),
    })),
    cues: captions.units.map(cue => {
      const indexes = mapped(cue, mapping);
      const pairs = comparison.pairs.filter(pair =>
        captions.tokens[pair[1]].unitIndex === captions.tokens[cue.first].unitIndex);
      const heard = [...new Set(pairs.map(pair => speech.tokens[pair[0]].unitIndex))]
        .map(index => speech.units[index]);
      return {
        cueId: cue.id, rowIds: cue.rowIds, start: cue.start, end: cue.end, locations: cue.locations,
        matchedTokens: pairs.length, totalTokens: cue.last - cue.first + 1,
        segmentIds: heard.map(unit => unit.id),
        overlapSeconds: round(intersectionSeconds([cue], union(heard))),
        ...(indexes ? offsets(
          [cue.start, cue.start], [cue.end, cue.end],
          boundary(speech, indexes[0], false), boundary(speech, indexes.at(-1), true)
        ) : { status: 'UNVERIFIED', reason: 'content-mismatch' }),
      };
    }),
  };
}

function sentenceMeasurements(narration, captions, speech, captionComparison, speechComparison) {
  const captionMap = new Map(captionComparison.pairs), speechMap = new Map(speechComparison.pairs);
  return narration.units.map(unit => {
    const captionIndexes = mapped(unit, captionMap), speechIndexes = mapped(unit, speechMap);
    if (!captionIndexes || !speechIndexes) {
      return { sentenceId: unit.id, status: 'UNVERIFIED', reason: 'content-mismatch', locations: unit.locations };
    }
    const cueUnits = [...new Set(captionIndexes.map(index => captions.tokens[index].unitIndex))]
      .map(index => captions.units[index]);
    const segmentUnits = [...new Set(speechIndexes.map(index => speech.tokens[index].unitIndex))]
      .map(index => speech.units[index]);
    return {
      sentenceId: unit.id, text: unit.text,
      ...offsets(
        boundary(captions, captionIndexes[0], false), boundary(captions, captionIndexes.at(-1), true),
        boundary(speech, speechIndexes[0], false), boundary(speech, speechIndexes.at(-1), true),
        unit.complete
      ),
      cueIds: cueUnits.map(cue => cue.id), segmentIds: segmentUnits.map(segment => segment.id),
      captionInterval: { start: cueUnits[0].start, end: cueUnits.at(-1).end },
      speechInterval: { start: segmentUnits[0].start, end: segmentUnits.at(-1).end },
      locations: cueUnits.flatMap(cue => cue.locations),
    };
  });
}

function checkFilmCaptions(options = {}) {
  const issues = [];
  const add = (code, status, message, details = {}) => issues.push({ ...details, code, status, message });
  const result = {
    tolerance: TOLERANCE,
    uncertainty: {
      wordSynchronization: 'UNVERIFIED', asrBoundaryAccuracy: 'UNVERIFIED',
      message: 'التفريغ يعطي مقاطع تقريبية؛ لا يثبت توقيت كل كلمة، ودقة حدوده غير مقاسة.',
    },
    issues, cues: [], counts: null, comparisons: null, sentences: [],
    coverage: null, repair: null, existingResults: {},
  };
  const finish = () => {
    const status = ['FAIL', 'REVIEW', 'UNVERIFIED'].find(value => issues.some(issue => issue.status === value)) || 'PASS';
    return {
      ...result, status, ok: status === 'PASS',
      reviewRequired: issues.some(issue =>
        ['REVIEW', 'UNVERIFIED'].includes(issue.status) || issue.reviewRequired === true),
    };
  };
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    add('invalid-input', 'FAIL', 'خيارات الفحص غير صالحة');
    return finish();
  }
  const declared = options.requirements === undefined ? {} : options.requirements;
  if (!declared || typeof declared !== 'object' || Array.isArray(declared) ||
      ['captions', 'transcription'].some(key => declared[key] !== undefined && typeof declared[key] !== 'boolean') ||
      (declared.precision !== undefined && !['sentence', 'word'].includes(declared.precision))) {
    add('invalid-requirements', 'FAIL', 'متطلبات التعليقات أو الدقة غير صالحة');
    return finish();
  }
  const requirements = { captions: true, transcription: true, precision: 'sentence', ...declared };
  const captionStatus = requirements.captions ? 'FAIL' : 'UNVERIFIED';
  const speechStatus = requirements.transcription ? 'FAIL' : 'UNVERIFIED';
  const existing = options.existingResults === undefined ? {} : options.existingResults;
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
    add('invalid-existing-results', 'FAIL', 'نتائج الفحوص السابقة غير صالحة');
    return finish();
  }
  result.existingResults = existing;
  for (const key of ['timing', 'margins', 'layout']) {
    const previous = existing[key];
    if (previous === undefined) continue;
    if (!previous || typeof previous !== 'object' || Array.isArray(previous) ||
        (previous.ok !== undefined && typeof previous.ok !== 'boolean') ||
        (previous.status !== undefined && !['PASS', 'FAIL', 'REVIEW', 'UNVERIFIED'].includes(previous.status))) {
      add('invalid-existing-results', 'FAIL', 'نتيجة فحص سابق غير صالحة', { check: key });
      return finish();
    }
    if (previous.ok === false || ['FAIL', 'REVIEW', 'UNVERIFIED'].includes(previous.status)) {
      add(`existing-${key}`, previous.ok === false ? 'FAIL' : previous.status,
        'نتيجة سابقة تمنع اعتماد التعليقات', { result: previous });
    }
  }
  if (typeof options.captionPath !== 'string' || !options.captionPath.trim()) {
    add('missing-caption-path', captionStatus, 'يلزم مسار التعليقات لتحديد موضع الإصلاح');
    return finish();
  }
  if (options.captions === undefined || options.captions === null) {
    add('missing-captions', captionStatus, 'التعليقات مفقودة', { locations: [{ path: options.captionPath }] });
    return finish();
  }
  let parsed;
  try {
    if (options.format === 'ass') parsed = parseAss(options.captions, options.captionPath);
    else if (options.format === 'kit') parsed = parseKit(options.captions, options.captionPath);
    else throw problem('unsupported-format', 'صيغة التعليقات غير مدعومة', [{ path: options.captionPath }]);
    if (!parsed.cues.length) throw problem('empty-cues', 'ملف التعليقات بلا مقاطع', [{ path: options.captionPath }]);
  } catch (error) {
    add(error.code || 'invalid-captions', captionStatus, error.code ? error.message : 'التعليقات غير صالحة', {
      locations: error.locations || [{ path: options.captionPath }],
    });
    return finish();
  }
  const captions = stream(parsed.cues);
  result.cues = parsed.cues.map(({ id, start, end, text, rowIds, locations }) => ({
    id, start, end, text, rowIds, locations,
  }));
  result.counts = { rawCues: parsed.rawCues, canonicalCues: parsed.cues.length, captionTokens: captions.tokens.length };
  if (typeof options.narration !== 'string' || !tokensOf(options.narration).length) {
    add('missing-narration', 'FAIL', 'نص السرد مفقود');
    return finish();
  }
  const narration = stream(narrationUnits(options.narration, options.narrationPath || '<narration>'));
  const recordComparison = (name, comparison) => {
    result.comparisons[name] = comparison;
    if (!comparison.ok) add('content-mismatch', 'FAIL', 'يوجد حذف أو زيادة أو تغيير ترتيب أو أرقام', {
      comparison: name, reviewRequired: name !== 'narrationCaptions',
    });
  };
  result.comparisons = { narrationCaptions: null, narrationSpeech: null, speechCaptions: null };
  try {
    recordComparison('narrationCaptions', compare(narration, captions));
    if (result.comparisons.narrationCaptions.ok) {
      const authored = authoredUnitComparison(
        options.narration, options.narrationPath || '<narration>', parsed.cues
      );
      for (const issue of authored.failures) {
        add('caption-unit-case', 'FAIL',
          `رمز الوحدة «${issue.actualSymbol}» لا يطابق السرد؛ استخدم «${issue.expectedSymbol}».`,
          issue);
      }
      for (const issue of authored.ambiguous) {
        add('caption-unit-case-ambiguous', 'UNVERIFIED',
          `تعذر التحقق من حالة رمز الوحدة «${issue.actualSymbol}»؛ يلزم مراجعة يدوية.`,
          issue);
      }
    }
  } catch (error) {
    add(error.code || 'comparison-error', 'UNVERIFIED', error.code ? error.message : 'تعذرت مقارنة التعليقات');
    return finish();
  }
  const transcription = options.transcription;
  if (!transcription || transcription[FINAL_ASR] !== transcription || !Object.isFrozen(transcription)) {
    add('missing-independent-transcription', speechStatus, 'يلزم تفريغ مستقل من الفيديو النهائي؛ ملف الكلمات لا يكفي');
    return finish();
  }
  let current;
  try { current = fingerprint(options.finalFile); }
  catch {
    add('invalid-final-file', speechStatus, 'تعذر قراءة الفيديو النهائي للتحقق من التفريغ');
    return finish();
  }
  if (!sameFile(current, transcription.finalFile)) {
    add('stale-transcription', speechStatus, 'التفريغ لا يخص النسخة النهائية الحالية؛ أعده بعد آخر مزج', {
      locations: [{ path: current.path }], reviewRequired: true,
    });
    return finish();
  }
  if (!transcription.segments.length && !transcription.text.trim()) {
    add('empty-transcription', speechStatus, 'تفريغ الفيديو النهائي فارغ');
    return finish();
  }
  let speech;
  try { speech = stream(heardUnits(transcription)); }
  catch (error) {
    add(error.code || 'invalid-transcription-segment', speechStatus,
      error.code ? error.message : 'مقاطع التفريغ غير صالحة', { locations: error.locations || [] });
    return finish();
  }
  try {
    recordComparison('narrationSpeech', compare(narration, speech));
    recordComparison('speechCaptions', compare(speech, captions));
    const { narrationCaptions, narrationSpeech, speechCaptions } = result.comparisons;
    result.coverage = coverage(captions, speech, speechCaptions, narrationCaptions);
    result.sentences = sentenceMeasurements(narration, captions, speech, narrationCaptions, narrationSpeech);
    for (const sentence of result.sentences) {
      if (sentence.status === 'FAIL') {
        add('sentence-offset', 'FAIL', 'فرق توقيت الجملة يتجاوز 0.3 ثانية ESTIMATE', sentence);
      } else if (sentence.status === 'REVIEW') {
        add('coarse-alignment', 'REVIEW', 'حدود الجملة أو دقة التفريغ تحتاج مراجعة', sentence);
      }
    }
    for (const cue of result.coverage.cues) {
      if (cue.status === 'FAIL') {
        add('cue-offset', 'FAIL', 'فرق توقيت التعليق يتجاوز 0.3 ثانية ESTIMATE', cue);
      } else if (cue.status === 'REVIEW') {
        add('coarse-cue-alignment', 'REVIEW', 'حدود التعليق داخل مقطع تقريبي؛ يلزم فحص التوقيت', cue);
      }
    }
    const gaps = result.coverage.uncoveredSpeechIntervals.filter(gap =>
      gap.end - gap.start > TOLERANCE.seconds + EPSILON);
    if (gaps.length) add('coverage-gaps', 'REVIEW',
      'توجد فترات من مقاطع الصوت بلا تعليقات؛ قد تشمل صمتاً وتحتاج مراجعة', {
        label: 'ESTIMATE', intervals: gaps,
        cueIds: captions.units.map(cue => cue.id),
        locations: captions.units.flatMap(cue => cue.locations),
      });
    if (requirements.precision === 'word') {
      add('word-precision', 'REVIEW', 'مطلوب توقيت الكلمات؛ تفريغ المقاطع لا يثبت هذه الدقة');
    }
    const allExact = requirements.precision === 'sentence' &&
      Object.values(result.comparisons).every(comparison => comparison.ok) &&
      result.sentences.length > 0 &&
      result.sentences.every(sentence => sentence.withinTolerance !== null) &&
      result.coverage.cues.every(cue => cue.withinTolerance !== null);
    if (allExact) {
      const values = [
        ...result.sentences.flatMap(sentence => [sentence.startOffsetSeconds, sentence.endOffsetSeconds]),
        ...result.coverage.cues.flatMap(cue => [cue.startOffsetSeconds, cue.endOffsetSeconds]),
      ];
      const shift = values[0];
      if (Math.abs(shift) > TOLERANCE.seconds + EPSILON &&
          values.every(value => Math.abs(value - shift) <= 0.01 + EPSILON)) {
        result.repair = {
          kind: 'rhythm-mapping', label: 'ESTIMATE', shiftSeconds: round(-shift),
          automatic: false, requiresExistingTiming: true,
          message: 'إزاحة ثابتة مرشحة؛ استخدم ربط الإيقاع الموجود للتحقق والإصلاح.',
          cueIds: captions.units.map(cue => cue.id),
          locations: captions.units.flatMap(cue => cue.locations),
        };
      }
    }
  } catch (error) {
    add(error.code || 'comparison-error', 'UNVERIFIED',
      error.code ? error.message : 'تعذرت مقارنة التعليقات؛ يلزم فحصها');
  }
  try {
    if (!sameFile(current, fingerprint(options.finalFile))) {
      result.repair = null;
      add('stale-transcription', speechStatus, 'تغيّر الفيديو أثناء الفحص؛ أعد التفريغ بعد آخر مزج', {
        locations: [{ path: current.path }], reviewRequired: true,
      });
    }
  } catch {
    result.repair = null;
    add('invalid-final-file', speechStatus, 'تعذر التحقق من ثبات الفيديو بعد الفحص', { reviewRequired: true });
  }
  return finish();
}

module.exports = {
  transcribeFinalFile, checkFilmCaptions, measureCaptionDwell, authoredUnitComparison,
  parseCaptionAss, parseCaptionKit, measureCaptionRows,
};

