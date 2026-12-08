'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const RELEASE = Object.freeze({ width: 2160, height: 3840 });
const MAX_HTML_BYTES = 16 * 1024 * 1024;
const STATUS = Object.freeze({
  PASS: 'ناجح', WARN: 'تحذير', FAIL: 'فشل',
  ERROR: 'غير مكتمل', INFO: 'معلومة', SKIP: 'غير منطبق'
});
const IDS = Object.freeze([
  'filmGate', 'pageQC', 'qcVideo', 'lintVideo',
  'judgeHtml', 'releaseProfile', 'integrity'
]);
const GATE_LABELS = Object.freeze({
  Probe: 'بيانات الملف',
  Motion: 'الحركة',
  'Freeze meter': 'قياس التجمّد',
  'Abrupt jumps': 'القفزات المفاجئة',
  'Freeze / black': 'التجمّد والسواد',
  Audio: 'الصوت',
  'Caption proxy': 'موضع الترجمة التقريبي',
  'Caption fragments': 'أجزاء الترجمة القصيرة',
  'Mechanism motion': 'حركة الآلية',
  'Backdrop drift': 'انزلاق الخلفية',
  'Loop reset': 'رجوع الحركة',
  'Quiet holds': 'الوقفات الصامتة',
  'Replay boundary': 'حد الإعادة'
});
const LIMITATIONS = Object.freeze([
  'هذه نتائج الفحوص الحالية؛ لا توجد درجة جودة جديدة أو عتبة جديدة للحكم على HTML.',
  'هذه الواجهة مخصصة لفيلم صفحة HTML؛ لذلك يطبق عليها فحص الصفحة الحالي عند 30 إطاراً في الثانية.',
  'أبعاد source هي إحداثيات التأليف المنطقية التي يقدمها المستدعي، وليست أبعاد ملف النشر.',
  'فحص HTML تقدير للمصدر؛ لا يثبت شكل البكسلات المنشورة أو صحة الآلية.',
  'بعض الفحوص تصغّر الإطارات داخلياً، لكنها تقرأ مسار مرشح النشر نفسه.',
  'يجب استدعاء validateRelease مباشرة قبل النشر؛ وعلى الناشر تثبيت الملف أو إرسال البايتات التي تحقق منها.',
  'التحقق بالبصمة يكشف التغيّر عند القراءة؛ لا يقفل الملف أثناء الفحوص أو بعدها.',
  'الكتابة الذرية تحتاج وحدة تدعم الروابط الصلبة؛ عند عدم دعمها يفشل الحفظ دون استبدال تقرير موجود.'
]);

function diagnostic(error) {
  return {
    name: String(error?.name || 'Error'),
    message: String(error?.message ?? error),
    code: error?.code == null ? null : String(error.code)
  };
}

/*
 * Report-write state model:
 * States: absent target, private stage, committed target.
 * Transitions: absent -> stage -> committed; pre-commit failure -> absent.
 * Preconditions: existing parent; a fresh target; same-directory hard links.
 * Postconditions: success exposes the entire serialized report.
 * Invariants: a target is never partial or overwritten; a stage is not a report.
 * Cleanup failure after commit leaves a complete target and is reported with
 * committed=true. A crash can leave an unreferenced stage.
 * Eventually a live call removes its stage; a fresh retry can commit after
 * a pre-commit crash. Existing committed targets always refuse replacement.
 */
function writeJsonAtomic(output, report, io = fs) {
  if (typeof output !== 'string' || !output.trim()) {
    throw new TypeError('يلزم مسار صالح للتقرير.');
  }
  const serialized = JSON.stringify(report, null, 2);
  if (typeof serialized !== 'string') throw new TypeError('التقرير غير صالح للحفظ.');
  const target = path.resolve(output);
  const stage = path.join(path.dirname(target),
    `.${path.basename(target)}.${randomUUID()}.tmp`);
  const errors = [];
  let created = false, committed = false;
  try {
    const fd = io.openSync(stage, 'wx', 0o600);
    created = true;
    try {
      io.writeFileSync(fd, `${serialized}\n`, 'utf8');
      io.fsyncSync(fd);
    } catch (error) {
      errors.push(error);
    }
    try {
      io.closeSync(fd);
    } catch (error) {
      errors.push(error);
    }
    if (!errors.length) {
      io.linkSync(stage, target);
      committed = true;
    }
  } catch (error) {
    errors.push(error);
  }
  if (created) {
    try {
      io.unlinkSync(stage);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) {
    const cause = errors.length === 1 ? errors[0] :
      new AggregateError(errors, 'تعذّر حفظ التقرير أو تنظيف ملفه المؤقت.');
    if (!committed) throw cause;
    const error = new Error('حُفظ التقرير كاملاً، لكن تعذّر حذف ملفه المؤقت.', { cause });
    error.committed = true;
    error.output = target;
    throw error;
  }
  return target;
}

function statIdentity(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs]
    .map(String).join(':');
}

function fingerprint(input, maxBytes = null, includeBytes = false) {
  const file = path.resolve(input);
  const fd = fs.openSync(file, 'r');
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    if (!before.isFile()) throw new Error(`المسار ليس ملفاً عادياً: ${file}`);
    if (maxBytes !== null && before.size > BigInt(maxBytes)) {
      throw new Error('حجم مصدر HTML يتجاوز الحد المسموح (16 ميبيبايت).');
    }
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const chunkSize = BigInt(buffer.length);
    const chunks = includeBytes ? [] : null;
    let remaining = before.size;
    while (remaining > 0n) {
      const length = fs.readSync(fd, buffer, 0,
        Number(remaining < chunkSize ? remaining : chunkSize), null);
      if (length === 0) break;
      const chunk = buffer.subarray(0, length);
      hash.update(chunk);
      if (includeBytes) chunks.push(Buffer.from(chunk));
      remaining -= BigInt(length);
    }
    const identity = statIdentity(before);
    if (remaining !== 0n ||
        identity !== statIdentity(fs.fstatSync(fd, { bigint: true })) ||
        identity !== statIdentity(fs.statSync(file, { bigint: true }))) {
      throw new Error(`تغيّر الملف أثناء قراءة بصمته: ${file}`);
    }
    const binding = { file, identity, sha256: hash.digest('hex') };
    return includeBytes ? { ...binding, bytes: Buffer.concat(chunks) } : binding;
  } finally {
    fs.closeSync(fd);
  }
}

function sameFingerprint(a, b) {
  return Boolean(a && b &&
    typeof a.file === 'string' && typeof a.identity === 'string' &&
    /^[a-f0-9]{64}$/.test(a.sha256) &&
    a.file === b.file && a.identity === b.identity && a.sha256 === b.sha256);
}

function runFilmGate(file, jsonPath) {
  const result = spawnSync(process.execPath, [
    path.resolve(__dirname, '../film-gate.js'), file, '--json', jsonPath
  ], {
    encoding: 'utf8', shell: false, windowsHide: true,
    timeout: 15 * 60 * 1000, maxBuffer: 128 * 1024 * 1024
  });
  let report = null, reportError = null;
  try {
    report = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  } catch (error) {
    reportError = diagnostic(error);
  }
  return {
    exitCode: result.status, signal: result.signal,
    stdout: String(result.stdout || ''), stderr: String(result.stderr || ''),
    error: result.error ? diagnostic(result.error) : null,
    reportError, report
  };
}

function runPageQC(file, jsonPath) {
  const page = require('../mf-page-qc');
  const report = page.analyzeVideo(file);
  page.writeJson(jsonPath, report);
  return report;
}

function filmEvidenceError(raw) {
  const checks = Array.isArray(raw?.report?.checks) ? raw.report.checks : [];
  const explain = (name, reason) =>
    `فحص «${name}» (${GATE_LABELS[name]}) غير مكتمل: ${reason} ` +
    'على المالك معالجة خطأ الأداة أو الملف المسجل ثم إعادة فحص الملف النهائي.';
  for (const name of Object.keys(GATE_LABELS)) {
    const rows = checks.filter(item => item?.name === name);
    if (rows.length !== 1) {
      return explain(name, `يلزم صف واحد؛ العدد المسجل ${rows.length}.`);
    }
    if (name === 'Freeze meter') {
      const data = rows[0].data;
      if (!data || typeof data !== 'object' || Array.isArray(data) ||
          !Object.hasOwn(data, 'available') || data.available !== true) {
        return explain(name, 'دليل قياس التجمّد غير متاح أو غير صالح.');
      }
    }
  }
  return null;
}

function filmStatus(raw) {
  const report = raw?.report;
  if (raw?.error || raw?.reportError || raw?.signal || !report ||
      ![0, 2].includes(raw.exitCode) || report.exitCode !== raw.exitCode ||
      report.toolError || typeof report.pass !== 'boolean' ||
      !Array.isArray(report.checks) || !report.checks.length ||
      !Array.isArray(report.failures) || !Array.isArray(report.warnings) ||
      report.checks.some(item => !item ||
        !Object.hasOwn(STATUS, item.status) || item.status === 'ERROR') ||
      filmEvidenceError(raw)) return 'ERROR';
  if (raw.exitCode !== 0 || !report.pass || report.failures.length ||
      report.checks.some(item => item.status === 'FAIL')) return 'FAIL';
  return report.warnings.length ||
    report.checks.some(item => item.status === 'WARN') ? 'WARN' : 'PASS';
}

function pageStatus(raw) {
  if (!raw || !['ok', 'error'].includes(raw.status) ||
      !Array.isArray(raw.errors) || !Array.isArray(raw.warnings)) return 'ERROR';
  if (raw.status === 'error' || raw.errors.length) return 'FAIL';
  if (raw.analysisCompleted !== true || !raw.video ||
      !Array.isArray(raw.frameDifferencesPerSecond) ||
      !raw.frameDifferencesPerSecond.length ||
      !Array.isArray(raw.freezes) || !Array.isArray(raw.cuts)) return 'ERROR';
  return raw.warnings.length ? 'WARN' : 'PASS';
}

function qcStatus(raw) {
  if (!raw || typeof raw.ok !== 'boolean' ||
      !Array.isArray(raw.fatal) || !Array.isArray(raw.warnings)) return 'ERROR';
  if (!raw.ok || raw.fatal.length) return 'FAIL';
  if (!raw.metrics || typeof raw.metrics.hasVideo !== 'boolean' ||
      typeof raw.metrics.hasAudio !== 'boolean') return 'ERROR';
  return raw.warnings.length ? 'WARN' : 'PASS';
}

function lintStatus(raw) {
  const measurement = raw?.measurements;
  if (!Array.isArray(raw?.findings) || !measurement || !raw.limits ||
      !Number.isInteger(measurement.expectedOpeningSamples) ||
      measurement.expectedOpeningSamples < 1 || measurement.expectedOpeningSamples > 3 ||
      measurement.decodedOpeningSamples !== measurement.expectedOpeningSamples ||
      !Array.isArray(measurement.openingSamples) ||
      measurement.openingSamples.length !== measurement.expectedOpeningSamples) return 'ERROR';
  if (raw.findings.some(f => typeof f !== 'string' || !f.startsWith('EMPTY-OPENING '))) {
    return 'FAIL';
  }
  return raw.findings.length ? 'WARN' : 'PASS';
}

function htmlStatus(raw) {
  return raw?.version === 1 && raw.metrics &&
    Object.keys(raw.metrics).length && Array.isArray(raw.warnings) &&
    Number.isFinite(raw.coverage) ? 'INFO' : 'ERROR';
}

const CLASSIFIERS = Object.freeze({
  filmGate: filmStatus, pageQC: pageStatus, qcVideo: qcStatus,
  lintVideo: lintStatus, judgeHtml: htmlStatus
});
const successful = status => ['PASS', 'WARN', 'INFO'].includes(status);
const releaseStatus = video =>
  video?.width === RELEASE.width && video?.height === RELEASE.height ? 'PASS' : 'FAIL';

// Describes the existing short-video code paths; performs no media detection.
function qcLimits(expect, metrics = {}) {
  const maxSilence = Number.isFinite(expect.maxSilence) ? expect.maxSilence : 3;
  const duration = Number.isFinite(metrics.formatDur) ? metrics.formatDur : metrics.videoDur;
  const step = (Math.max(420, duration - 120) - 300) / 4;
  return {
    required: { hasVideo: true, hasAudio: true, kind: 'short',
      width: expect.width, height: expect.height },
    audioVideoDuration: { maximumDifferenceSeconds: 1, failureComparison: '>' },
    expectedDuration: { seconds: expect.durationSeconds,
      maximumDifferenceSeconds: Math.max(1, 0.002 * expect.durationSeconds),
      failureComparison: '>' },
    silence: { noise: '-50dB',
      minimumDetectionSeconds: Math.max(0, Math.min(3, maxSilence)),
      maximumSeconds: maxSilence, failureComparison: '>' },
    black: { minimumDetectionSeconds: 2, pixelThreshold: 0.10,
      maximumSeconds: 2, failureComparison: '>',
      pictureThreshold: 'ffmpeg default; not explicitly set',
      allowedStartAtOrAfter: expect.blackAfterSeconds == null
        ? null : Number(expect.blackAfterSeconds) - 10 },
    freeze: { noise: 0.003, minimumDetectionSeconds: 2.5,
      maximumSeconds: 2.5, failureComparison: '>' },
    integratedLufs: { minimum: -17, maximum: -13, severity: 'warning' },
    truePeak: { maximum: -1, units: 'dBFS',
      failureComparison: '>', severity: 'warning' },
    stereo: { required: Boolean(expect.stereo),
      maximumAbsoluteBalanceDb: 1, measurementSeconds: 120, severity: 'warning' },
    sampling: { longVideoThresholdSeconds: 1200,
      windows: duration > 1200 ? [
        { ss: 0, t: Math.min(300, duration) },
        { ss: Math.round(300 + step), t: 120 },
        { ss: Math.round(300 + 2 * step), t: 120 },
        { ss: Math.round(300 + 3 * step), t: 120 }
      ] : null }
  };
}

function tableRow(check, label = check.label, status = check.status,
  measurements = check.measurements, detail = check.error ?? null) {
  return {
    checker: check.id, label, status, result: STATUS[status] || String(status),
    detail, measurements, limits: check.limits, limitations: check.limitations
  };
}

/**
 * Runs existing checks on one final candidate and its HTML source.
 * Reports are returned, not cached. No publishing or upload occurs here.
 */
async function runMediaChecks(options, deps = {}) {
  const { videoPath, htmlPath, source, expect = {} } = options || {};
  if (typeof videoPath !== 'string' || !videoPath ||
      typeof htmlPath !== 'string' || !htmlPath ||
      !source || !Number.isInteger(source.width) || source.width <= 0 ||
      !Number.isInteger(source.height) || source.height <= 0 ||
      !Number.isFinite(source.duration) || source.duration <= 0 ||
      source.duration > 3600 || !expect || typeof expect !== 'object' ||
      Array.isArray(expect)) {
    throw new TypeError('يلزم ملف نهائي ومصدر HTML وأبعاد تأليف ومدة صالحة.');
  }
  const logical = {
    width: source.width, height: source.height, duration: source.duration
  };
  const htmlOptions = {
    ...logical, words: options.words ?? [], minContrast: options.minContrast ?? 4.5
  };
  const file = path.resolve(videoPath), htmlFile = path.resolve(htmlPath);
  const bindings = {
    video: fingerprint(file), source: fingerprint(htmlFile, MAX_HTML_BYTES)
  };
  const { bytes: htmlBytes } = fingerprint(htmlFile, MAX_HTML_BYTES, true);
  if (createHash('sha256').update(htmlBytes).digest('hex') !== bindings.source.sha256) {
    throw new Error('تغيّر مصدر HTML أثناء قراءته؛ يلزم فحص جديد.');
  }
  const html = htmlBytes.toString('utf8');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'film-media-checks-'));
  const reportPaths = {
    filmGate: path.join(directory, 'film-gate.json'),
    pageQC: path.join(directory, 'page-qc.json')
  };
  const qcExpect = {
    ...expect, kind: 'short', silent: false,
    width: RELEASE.width, height: RELEASE.height, durationSeconds: logical.duration
  };
  const checks = [];

  async function collect(id, label, invoke, describe) {
    let raw = null;
    try {
      raw = await invoke();
      checks.push({ id, label, raw, ...describe(raw) });
    } catch (error) {
      checks.push({
        id, label, raw, status: 'ERROR', error: diagnostic(error),
        measurements: raw, limits: null,
        limitations: ['لم يكتمل هذا الفحص؛ نجاح فحص آخر لا يعوّضه.']
      });
    }
  }

  await collect('filmGate', 'بوابة الفيلم',
    () => (deps.filmGate || runFilmGate)(file, reportPaths.filmGate),
    raw => {
      const error = filmEvidenceError(raw);
      return {
        status: filmStatus(raw), measurements: raw,
        ...(error ? { error: diagnostic(new Error(error)) } : {}),
        limits: raw?.report?.thresholds ?? null,
        limitations: raw?.report?.limitations ?? ['تقرير البوابة غير مكتمل.']
      };
    });
  await collect('pageQC', 'الفحص التقني للصفحة',
    () => (deps.pageQC || runPageQC)(file, reportPaths.pageQC),
    raw => ({
      status: pageStatus(raw), measurements: raw, limits: raw?.thresholds ?? null,
      limitations: [
        raw?.interpretation || 'إشارات التجمّد والقطع تحتاج مراجعة بشرية.',
        'يقاس YDIF على الإطارات الأصلية؛ وحدته فرق الإضاءة وليست مسافة بالبكسل.'
      ]
    }));
  await collect('qcVideo', 'فحص الفيديو والصوت',
    () => (deps.qcVideo || require('../../videoQC').qcVideo)(file, qcExpect),
    raw => ({
      status: qcStatus(raw), measurements: raw,
      limits: qcLimits(qcExpect, raw?.metrics),
      limitations: [
        'الأخطاء والتحذيرات والقياسات الأصلية محفوظة معاً في هذا الصف.',
        'المقياس المفقود ليس صفراً؛ بعض المقاييس المفقودة لا ترفضها evaluateQC وحدها.',
        'بعد 1200 ثانية يفحص qcVideo نوافذ فقط، والجهارة من النافذة الأولى.',
        'محلل الصمت الحالي لا يغلق الصمت المفتوح عند النهاية؛ تبقى نتيجة بوابة الفيلم مستقلة.',
        'فترات السواد المفتوحة بلا black_end قد لا تظهر في محلل qcVideo الحالي.',
        'بعض مدد المسارات قد تستعمل مدة الحاوية بديلاً عند غياب مدة المسار.',
        'parseProbe الحالي يختار أول مسار فيديو؛ أبعاد النشر تؤخذ من مسار الصفحة القابل للاستخدام.',
        'الذروة الحقيقية من الفحص الموجود فقط؛ لا يوجد قياس إضافي لها.'
      ]
    }));
  await collect('lintVideo', 'فحص البداية والتجمّد',
    () => (deps.lintVideo || require('../video-lint').lintVideo)(file),
    raw => ({
      status: lintStatus(raw), measurements: raw,
      limits: raw?.limits ?? null, limitations: raw?.limitations ?? []
    }));
  await collect('judgeHtml', 'تقدير تخطيط المصدر',
    () => (deps.judgeHtml || require('./html-rubric').judgeHtml)(html, htmlOptions),
    raw => ({
      status: htmlStatus(raw), measurements: raw,
      limits: {
        ...logical, minContrast: htmlOptions.minContrast, releaseScoreThreshold: null,
        evidence: raw?.metrics ? Object.fromEntries(Object.entries(raw.metrics)
          .map(([name, metric]) => [name, metric.evidence])) : null
      },
      limitations: [
        ...(raw?.warnings || []),
        'الدرجات والتغطية من judgeHtml كما هي؛ لا تتحول إلى درجة أو عتبة نشر جديدة.'
      ]
    }));

  const pageVideo = checks.find(check => check.id === 'pageQC')?.raw?.video;
  const releaseMeasurement = {
    width: pageVideo?.width ?? null, height: pageVideo?.height ?? null,
    streamIndex: pageVideo?.streamIndex ?? null, metadataSource: 'pageQC.video'
  };
  checks.push({
    id: 'releaseProfile', label: 'أبعاد ملف النشر',
    status: releaseStatus(pageVideo), raw: releaseMeasurement,
    measurements: releaseMeasurement, limits: RELEASE,
    limitations: [
      'تؤخذ الأبعاد من ffprobe للملف النهائي ومسار الفيديو غير المرفق كصورة.',
      '1080×1920 صالح للفحوص المستقلة، لكنه لا يحقق سياسة نشر المصنع.'
    ]
  });
  await collect('integrity', 'ثبات الملف والمصدر',
    () => ({
      video: fingerprint(file), source: fingerprint(htmlFile, MAX_HTML_BYTES)
    }),
    raw => ({
      status: sameFingerprint(bindings.video, raw.video) &&
        sameFingerprint(bindings.source, raw.source) ? 'PASS' : 'FAIL',
      measurements: { before: bindings, after: raw },
      limits: { mustMatch: ['file', 'identity', 'sha256'] },
      limitations: ['هذا تحقق حتى لحظة القراءة؛ يلزم تحقق حديث قبل النشر.']
    }));

  const rows = [];
  for (const check of checks) {
    rows.push(tableRow(check));
    if (check.id === 'filmGate' && Array.isArray(check.raw?.report?.checks)) {
      for (const item of check.raw.report.checks) {
        if (!item || typeof item !== 'object') continue;
        rows.push(tableRow(check,
          `${check.label}: ${GATE_LABELS[item.name] ||
            (item.name === 'Replay boundary' ? 'حد الإعادة' :
              item.name === 'Quiet holds' ? 'الوقفات الصامتة' : item.name)}`,
          item.status, item.data ?? null, item.detail));
      }
    }
    if (check.id === 'judgeHtml' && check.raw?.metrics) {
      for (const [name, metric] of Object.entries(check.raw.metrics)) {
        rows.push(tableRow(check, `${check.label}: ${name}`, 'INFO', metric,
          metric.evidence));
      }
    }
  }
  return {
    version: 1, videoPath: file, htmlPath: htmlFile, source: logical,
    releaseProfile: RELEASE, expect: qcExpect, bindings, reportPaths,
    checks, rows, limitations: [...LIMITATIONS],
    ok: checks.every(check => successful(check.status))
  };
}

/** Rechecks existing verdicts and file bindings immediately before publishing. */
function validateRelease(report) {
  const failures = [];
  const checks = Array.isArray(report?.checks) ? report.checks : [];
  const one = id => checks.find(check => check?.id === id);
  for (const check of checks) {
    if (check?.id !== 'filmGate') continue;
    const error = filmEvidenceError(check.raw);
    if (error) failures.push(error);
  }
  let valid = report?.version === 1 && report.ok === true &&
    report.releaseProfile?.width === RELEASE.width &&
    report.releaseProfile?.height === RELEASE.height &&
    checks.length === IDS.length &&
    IDS.every(id => checks.filter(check => check?.id === id).length === 1) &&
    checks.every(check => !check.error && successful(check.status));
  if (valid) {
    valid = Object.entries(CLASSIFIERS).every(([id, classify]) => {
      const check = one(id);
      return check.status === classify(check.raw) && successful(check.status);
    });
    const pageVideo = one('pageQC').raw?.video;
    const after = one('integrity').raw;
    valid = valid && one('filmGate').raw?.report?.file === report.videoPath &&
      one('pageQC').raw?.file === report.videoPath &&
      releaseStatus(pageVideo) === 'PASS' &&
      one('releaseProfile').status === 'PASS' &&
      one('releaseProfile').raw?.width === pageVideo?.width &&
      one('releaseProfile').raw?.height === pageVideo?.height &&
      one('integrity').status === 'PASS' &&
      sameFingerprint(report.bindings?.video, after?.video) &&
      sameFingerprint(report.bindings?.source, after?.source);
  }
  if (!valid) failures.push('التقرير لا يجيز نشر ملف المصنع بدقة 2160×3840.');
  for (const [key, label, file] of [
    ['video', 'الفيديو النهائي', report?.videoPath],
    ['source', 'مصدر HTML', report?.htmlPath]
  ]) {
    try {
      if (!report?.bindings?.[key] ||
          !sameFingerprint(report.bindings[key],
            fingerprint(file, key === 'source' ? MAX_HTML_BYTES : null))) {
        failures.push(`تغيّر ${label} بعد الفحص؛ يلزم فحص جديد.`);
      }
    } catch (error) {
      failures.push(`تعذّر التحقق من ${label}: ${error.message}`);
    }
  }
  return { ok: failures.length === 0, failures };
}

module.exports = { runMediaChecks, validateRelease, writeJsonAtomic };
