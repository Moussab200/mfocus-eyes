// فحص الجودة الآلي للفيديو النهائي قبل النشر (Quality Control)
// يكشف تلقائياً: قص الفيديو أو الصوت، الشاشات السوداء، تجمد الصورة، فترات الصمت،
// عدم توازن قناتي الاستريو، وانحراف مستويات الجهارة (LUFS) والذروة الحقيقية (True Peak).

const {
  measureFileLufs,
  parseIntegratedLufs,
  measureChannelBalance,
  parseChannelRms,
} = require('./ambientSound');
const {
  run,
  ffprobeDuration,
} = require('./thumbnail');

/**
 * يحلل مخرجات ffprobe JSON لاستخراج خصائص الفيديو والصوت.
 * دالة صرفة قابلة للاختبار بلا ffprobe.
 * ffprobe -v error -show_entries stream=codec_type,duration,width,height:format=duration -of json
 * @param {string|object} jsonText
 * @returns {{ videoDur: number|null, audioDur: number|null, formatDur: number|null, width: number|null, height: number|null, hasAudio: boolean, hasVideo: boolean }}
 */
function parseProbe(jsonText) {
  let parsed = null;
  if (typeof jsonText === 'object' && jsonText !== null) {
    parsed = jsonText;
  } else if (typeof jsonText === 'string') {
    try {
      parsed = JSON.parse(jsonText.trim() || '{}');
    } catch {
      parsed = {};
    }
  } else {
    parsed = {};
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const vStream = streams.find(s => s && s.codec_type === 'video');
  const aStream = streams.find(s => s && s.codec_type === 'audio');

  const hasVideo = Boolean(vStream);
  const hasAudio = Boolean(aStream);

  let formatDur = null;
  if (parsed.format && parsed.format.duration != null) {
    const fd = parseFloat(parsed.format.duration);
    if (Number.isFinite(fd)) formatDur = fd;
  }

  let videoDur = null;
  if (vStream && vStream.duration != null) {
    const vd = parseFloat(vStream.duration);
    if (Number.isFinite(vd)) videoDur = vd;
  }
  if (videoDur === null && hasVideo && formatDur !== null) {
    videoDur = formatDur;
  }

  let audioDur = null;
  if (aStream && aStream.duration != null) {
    const ad = parseFloat(aStream.duration);
    if (Number.isFinite(ad)) audioDur = ad;
  }
  if (audioDur === null && hasAudio && formatDur !== null) {
    audioDur = formatDur;
  }

  let width = null;
  let height = null;
  if (vStream) {
    const w = parseInt(vStream.width, 10);
    const h = parseInt(vStream.height, 10);
    if (Number.isFinite(w) && w > 0) width = w;
    if (Number.isFinite(h) && h > 0) height = h;
  }

  return {
    videoDur,
    audioDur,
    formatDur,
    width,
    height,
    hasAudio,
    hasVideo,
  };
}

/**
 * يستخرج فترات السواد من مخرجات فلتر blackdetect في stderr.
 * يبحث عن أسطر: black_start:X black_end:Y black_duration:Z
 * دالة صرفة ترجع مصفوفة [{start, end, duration}].
 * @param {string} stderr
 * @returns {Array<{ start: number, end: number, duration: number }>}
 */
function parseBlackdetect(stderr) {
  if (typeof stderr !== 'string' || !stderr) return [];
  const results = [];
  const regex = /black_start:\s*([+-]?[\d.]+(?:[eE][+-]?\d+)?).*?black_end:\s*([+-]?[\d.]+(?:[eE][+-]?\d+)?).*?black_duration:\s*([+-]?[\d.]+(?:[eE][+-]?\d+)?)/g;
  let match;
  while ((match = regex.exec(stderr)) !== null) {
    const start = parseFloat(match[1]);
    const end = parseFloat(match[2]);
    const duration = parseFloat(match[3]);
    if (Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(duration)) {
      results.push({ start, end, duration });
    }
  }
  return results;
}

/**
 * يستخرج فترات تجمد الصورة من مخرجات فلتر freezedetect في stderr.
 * يتعامل مع الصيغ: lavfi.freezedetect.freeze_start: X / freeze_end / freeze_duration
 * دالة صرفة ترجع مصفوفة [{start, end, duration}].
 * @param {string} stderr
 * @returns {Array<{ start: number, end: number, duration: number }>}
 */
function parseFreezedetect(stderr) {
  return parseFreezedetectUntil(stderr);
}

function parseFreezedetectUntil(stderr, end) {
  if (typeof stderr !== 'string' || !stderr) return [];
  const results = [];
  const lines = stderr.split(/\r?\n/);
  let current = null;

  for (const line of lines) {
    const startMatch = line.match(/(?:lavfi\.freezedetect\.)?freeze_start:\s*([+-]?[\d.]+(?:[eE][+-]?\d+)?)/i);
    const durMatch = line.match(/(?:lavfi\.freezedetect\.)?freeze_duration:\s*([+-]?[\d.]+(?:[eE][+-]?\d+)?)/i);
    const endMatch = line.match(/(?:lavfi\.freezedetect\.)?freeze_end:\s*([+-]?[\d.]+(?:[eE][+-]?\d+)?)/i);

    if (startMatch) {
      if (current && current.start !== undefined && (current.duration !== undefined || current.end !== undefined)) {
        if (current.duration === undefined && current.end !== undefined) {
          current.duration = current.end - current.start;
        } else if (current.end === undefined && current.duration !== undefined) {
          current.end = current.start + current.duration;
        }
        results.push(current);
      }
      current = { start: parseFloat(startMatch[1]) };
    }

    if (durMatch && current) {
      current.duration = parseFloat(durMatch[1]);
    }

    if (endMatch && current) {
      current.end = parseFloat(endMatch[1]);
    }

    if (current && current.start !== undefined && current.end !== undefined && current.duration !== undefined) {
      results.push(current);
      current = null;
    }
  }

  if (current && current.start !== undefined) {
    if (current.duration !== undefined && current.end === undefined) {
      current.end = current.start + current.duration;
      results.push(current);
    } else if (current.end !== undefined && current.duration === undefined) {
      current.duration = current.end - current.start;
      results.push(current);
    } else if (Number.isFinite(end) && end >= current.start) {
      // لا يطبع الفلتر نهاية التجمد إذا استمر حتى نهاية الفحص.
      current.end = end;
      current.duration = end - current.start;
      results.push(current);
    }
  }

  return results;
}

/**
 * يستخرج فترات الصمت من مخرجات فلتر silencedetect في stderr.
 * يبحث عن: silence_start / silence_end / silence_duration
 * دالة صرفة ترجع مصفوفة [{start, end, duration}].
 * @param {string} stderr
 * @returns {Array<{ start: number, end: number, duration: number }>}
 */
function parseSilencedetect(stderr) {
  return parseSilencedetectUntil(stderr).silences;
}

function parseSilencedetectUntil(stderr, end) {
  if (typeof stderr !== 'string' || !stderr) {
    return { silences: [], incomplete: false };
  }
  const results = [];
  const lines = stderr.split(/\r?\n/);
  let current = null;

  for (const line of lines) {
    const startMatch = line.match(/silence_start:\s*([+-]?[\d.]+(?:[eE][+-]?\d+)?)/i);
    const durMatch = line.match(/silence_duration:\s*([+-]?[\d.]+(?:[eE][+-]?\d+)?)/i);
    const endMatch = line.match(/silence_end:\s*([+-]?[\d.]+(?:[eE][+-]?\d+)?)/i);

    if (startMatch) {
      if (current && current.start !== undefined && (current.duration !== undefined || current.end !== undefined)) {
        if (current.duration === undefined && current.end !== undefined) {
          current.duration = current.end - current.start;
        } else if (current.end === undefined && current.duration !== undefined) {
          current.end = current.start + current.duration;
        }
        results.push(current);
      }
      current = { start: parseFloat(startMatch[1]) };
    }

    if (durMatch && current) {
      current.duration = parseFloat(durMatch[1]);
    }

    if (endMatch && current) {
      current.end = parseFloat(endMatch[1]);
    }

    if (current && current.start !== undefined && current.end !== undefined && current.duration !== undefined) {
      results.push(current);
      current = null;
    }
  }

  if (current && current.start !== undefined) {
    if (current.duration !== undefined && current.end === undefined) {
      current.end = current.start + current.duration;
      results.push(current);
    } else if (current.end !== undefined && current.duration === undefined) {
      current.duration = current.end - current.start;
      results.push(current);
    } else if (Number.isFinite(end) && end > 0 && end >= current.start) {
      current.end = end;
      current.duration = end - current.start;
      results.push(current);
    } else {
      return { silences: results, incomplete: true };
    }
  }

  return { silences: results, incomplete: false };
}

/**
 * يستخرج قيمة الذروة الحقيقية (True peak) بالديسيبل من قسم True peak في مخرجات ebur128.
 * دالة صرفة ترجع رقماً أو null ولا ترمي أي استثناءات.
 * @param {string} stderrText
 * @returns {number|null}
 */
function parseTruePeak(stderrText) {
  if (typeof stderrText !== 'string' || !stderrText) {
    return null;
  }
  const summaryIndex = stderrText.lastIndexOf('Summary:');
  const targetText = summaryIndex !== -1 ? stderrText.slice(summaryIndex) : stderrText;
  const tpIndex = targetText.lastIndexOf('True peak:');
  const searchArea = tpIndex !== -1 ? targetText.slice(tpIndex) : targetText;
  const match = searchArea.match(/Peak:\s*([+-]?[\d.]+)\s*dBFS/i);
  if (!match) return null;
  const val = parseFloat(match[1]);
  return Number.isFinite(val) ? val : null;
}

/**
 * يقيّم مقاييس الجودة مقابل التوقعات ويحدد الأخطاء القاتلة والتحذيرات بنصوص عربية واضحة.
 * دالة صرفة قابلة للاختبار بلا تشغيل ffmpeg.
 * @param {object} metrics المقاييس المستخرجة
 * @param {object} [expect={}] التوقعات والقواعد
 * @param {boolean} [expect.silent=false] هل الفيديو صامت عمداً
 * @param {string} [expect.kind] نوع الفيديو ('short' | 'ambient' | غيره)
 * @param {number} [expect.durationSeconds] المدة المتوقعة بالثواني
 * @param {number} [expect.width] العرض المتوقع
 * @param {number} [expect.height] الارتفاع المتوقع
 * @param {number} [expect.maxSilence=3] أقصى مدة صمت مسموحة بالثواني
 * @param {number} [expect.blackAfterSeconds] أي سواد يبدأ بعد هذه الثانية مسموح
 * @param {boolean} [expect.stereo=false] هل يتوقع صوت استريو متوازن
 * @returns {{ ok: boolean, fatal: string[], warnings: string[] }}
 */
function evaluateQC(metrics = {}, expect = {}) {
  const fatal = [];
  const warnings = [];
  const m = metrics || {};
  const exp = expect || {};

  // 1. فحص وجود مسار الفيديو والصوت
  if (!m.hasVideo) {
    fatal.push('الفيديو لا يحتوي على مسار مرئي (فيديو).');
  }
  if (!exp.silent && !m.hasAudio) {
    fatal.push('الفيديو لا يحتوي على مسار صوتي.');
  }

  // 2. تطابق مدة الفيديو مع الصوت (|videoDur - audioDur| > 1)
  if (!exp.silent && m.hasAudio && m.hasVideo &&
      Number.isFinite(m.videoDur) && Number.isFinite(m.audioDur)) {
    const diff = Math.abs(m.videoDur - m.audioDur);
    if (diff > 1) {
      if (m.videoDur < m.audioDur) {
        fatal.push(`المدة ${m.videoDur}ث بدل ${m.audioDur}ث — الفيديو مقصوص`);
      } else {
        fatal.push(`المدة ${m.audioDur}ث بدل ${m.videoDur}ث — الصوت مقصوص`);
      }
    }
  }

  // 3. تطابق المدة الكلية مع المدة المتوقعة (|formatDur - expect.durationSeconds| > max(1, 0.002 * expected))
  if (exp.durationSeconds !== undefined && exp.durationSeconds !== null) {
    const expectedDur = Number(exp.durationSeconds);
    if (Number.isFinite(expectedDur) && expectedDur > 0) {
      const actualDur = Number.isFinite(m.formatDur)
        ? m.formatDur
        : (Number.isFinite(m.videoDur) ? m.videoDur : null);
      if (actualDur !== null) {
        const allowedDiff = Math.max(1, 0.002 * expectedDur);
        const durDiff = Math.abs(actualDur - expectedDur);
        if (durDiff > allowedDiff) {
          fatal.push(`المدة الكلية ${actualDur}ث تختلف عن المدة المتوقعة ${expectedDur}ث بأكثر من ${allowedDiff.toFixed(2)}ث`);
        }
      }
    }
  }

  // 4. مطابقة الأبعاد
  if (exp.width !== undefined && exp.width !== null &&
      exp.height !== undefined && exp.height !== null) {
    const expW = Number(exp.width);
    const expH = Number(exp.height);
    if (m.width !== expW || m.height !== expH) {
      fatal.push(`أبعاد الفيديو (${m.width}×${m.height}) لا تطابق الأبعاد المطلوبة (${expW}×${expH})`);
    }
  } else if (exp.width !== undefined && exp.width !== null) {
    const expW = Number(exp.width);
    if (m.width !== expW) {
      fatal.push(`عرض الفيديو (${m.width}) لا يطابق العرض المطلوب (${expW})`);
    }
  } else if (exp.height !== undefined && exp.height !== null) {
    const expH = Number(exp.height);
    if (m.height !== expH) {
      fatal.push(`ارتفاع الفيديو (${m.height}) لا يطابق الارتفاع المطلوب (${expH})`);
    }
  }

  // 5. فترات الصمت (أطول من maxSilence ?? 3 ثوانٍ)
  if (!exp.silent && Array.isArray(m.silences)) {
    const maxSilence = typeof exp.maxSilence === 'number' && Number.isFinite(exp.maxSilence)
      ? exp.maxSilence
      : 3;
    for (const s of m.silences) {
      if (s && typeof s.duration === 'number' && s.duration > maxSilence) {
        fatal.push(`رصد صمت لمدة ${s.duration}ث يتجاوز الحد المسموح (${maxSilence}ث)`);
      }
    }
  }

  // 6. فترات السواد (blackdetect) أطول من 2ث خارج فترة الشاشة السوداء المقصودة
  if (Array.isArray(m.blacks)) {
    for (const b of m.blacks) {
      if (b && typeof b.duration === 'number' && b.duration > 2) {
        const isAllowed = exp.blackAfterSeconds !== undefined &&
                          exp.blackAfterSeconds !== null &&
                          typeof b.start === 'number' &&
                          b.start >= (Number(exp.blackAfterSeconds) - 10);
        if (!isAllowed) {
          fatal.push(`رصد شاشة سوداء لمدة ${b.duration}ث تبدأ عند ${b.start}ث خارج الفترة المسموحة`);
        }
      }
    }
  }

  // 7. تجمد الصورة للشورتس فقط (expect.kind === 'short' وتجمد > 2.5ث)
  if (exp.kind === 'short' && Array.isArray(m.freezes)) {
    for (const f of m.freezes) {
      if (f && typeof f.duration === 'number' && f.duration > 2.5) {
        fatal.push(`رصد تجمد صورة لمدة ${f.duration}ث يبدأ عند ${f.start}ث (غير مسموح بالشورتس)`);
      }
    }
  }

  // ── التحذيرات (Warnings) ──
  // 1. مستوى الجهارة المتكاملة LUFS (الشورتس [-17, -13]، غير هيك [-20, -16])
  const [minLufs, maxLufs] = exp.kind === 'short' ? [-17, -13] : [-20, -16];
  if (!exp.silent && m.lufs !== undefined && m.lufs !== null && Number.isFinite(m.lufs)) {
    if (m.lufs < minLufs || m.lufs > maxLufs) {
      warnings.push(`مستوى الجهارة (${m.lufs} LUFS) خارج النطاق المستهدف [${minLufs}, ${maxLufs}]`);
    }
  }

  // 2. الذروة الحقيقية True peak > -1 dBFS
  if (!exp.silent && m.truePeak !== undefined && m.truePeak !== null && Number.isFinite(m.truePeak)) {
    if (m.truePeak > -1) {
      warnings.push(`ذروة الصوت الحقيقية (${m.truePeak} dBFS) تتجاوز الحد الموصى به (-1 dBFS)`);
    }
  }

  // 3. فرق توازن الاستريو |balanceDb| > 1 إذا كان expect.stereo مطلوباً
  if (exp.stereo && m.balanceDb !== undefined && m.balanceDb !== null && Number.isFinite(m.balanceDb)) {
    if (Math.abs(m.balanceDb) > 1) {
      warnings.push(`فرق توازن الاستريو (${m.balanceDb} dB) يتجاوز الحد المسموح (1 dB)`);
    }
  }

  return {
    ok: fatal.length === 0,
    fatal,
    warnings,
  };
}

/**
 * فاحص الجودة الآلي الشامل للفيديو عبر ffprobe وffmpeg.
 * لا يرمي أي استثناءات مطلقاً.
 * @param {string} filePath مسار الفيديو
 * @param {object} [expect={}] التوقعات والقواعد
 * @param {object} [deps={}] التبعيات الممررة للاختبار (deps.run, deps.probe, deps.measureChannelBalance, deps.timeoutMs)
 * @returns {Promise<{ ok: boolean, fatal: string[], warnings: string[], metrics: object, checkedAt: string }>}
 */
async function qcVideo(filePath, expect = {}, deps = {}) {
  const checkedAt = new Date().toISOString();
  try {
    const runner = deps.run || run;
    const probeFn = deps.probe;
    const balanceFn = deps.measureChannelBalance || measureChannelBalance;
    const timeoutMs = deps.timeoutMs || 120_000;

    // 1. فحص ffprobe لاستخراج البيانات الأساسية
    let probeJson;
    if (typeof probeFn === 'function') {
      const res = await probeFn(filePath);
      probeJson = typeof res === 'string' ? res : JSON.stringify(res);
    } else {
      const { stdout } = await runner(
        'ffprobe',
        [
          '-v', 'error',
          '-show_entries', 'stream=codec_type,duration,width,height:format=duration',
          '-of', 'json',
          filePath,
        ],
        timeoutMs
      );
      probeJson = stdout;
    }

    const probe = parseProbe(probeJson);
    const audioDuration = [probe.audioDur, probe.formatDur, probe.videoDur]
      .find(duration => Number.isFinite(duration) && duration > 0) ?? null;
    const totalDuration = Number.isFinite(probe.formatDur)
      ? probe.formatDur
      : (Number.isFinite(probe.videoDur) ? probe.videoDur : 0);

    let blacks = [];
    let freezes = [];
    let silences = [];
    let silenceIncomplete = false;
    let lufs = null;
    let truePeak = null;

    // 2. فحص الفيديو والصوت عبر ffmpeg (مركب بفلتر موحد)
    // للأمبيانت (kind !== 'short'): pix_th=0.05 (سواد حقيقي مش مشهد ليلي معتم)، وللشورتس: pix_th=0.10
    const blackPixTh = expect.kind === 'short' ? '0.10' : '0.05';
    const silenceDuration = typeof expect.maxSilence === 'number' && Number.isFinite(expect.maxSilence)
      ? Math.max(0, Math.min(3, expect.maxSilence))
      : 3;
    // للفيديوهات الأطول من 20 دقيقة (1200 ثانية): فحص عينات (أول 5 دقائق + 3 نوافذ بدقيقتين موزعة)
    const isLongVideo = totalDuration > 1200;

    if (!isLongVideo) {
      const args = ['-hide_banner', '-nostats', '-i', filePath];
      if (probe.hasVideo) {
        args.push('-vf', `blackdetect=d=2:pix_th=${blackPixTh},freezedetect=n=0.003:d=2.5`);
      }
      if (probe.hasAudio) {
        args.push('-af', `silencedetect=noise=-50dB:d=${silenceDuration},ebur128=peak=true`);
      }
      args.push('-f', 'null', '-');

      const { stderr } = await runner('ffmpeg', args, timeoutMs);

      blacks = parseBlackdetect(stderr);
      freezes = parseFreezedetectUntil(stderr, probe.videoDur);
      const silenceResult = parseSilencedetectUntil(stderr, audioDuration);
      silences = silenceResult.silences;
      silenceIncomplete = silenceResult.incomplete;
      lufs = parseIntegratedLufs(stderr);
      truePeak = parseTruePeak(stderr);
    } else {
      // نوافذ العينات للفيديوهات الطويلة
      const remStart = 300;
      const remEnd = Math.max(remStart + 120, totalDuration - 120);
      const step = (remEnd - remStart) / 4;

      const windows = [
        { ss: 0, t: Math.min(300, totalDuration) },
        { ss: Math.round(remStart + step), t: 120 },
        { ss: Math.round(remStart + 2 * step), t: 120 },
        { ss: Math.round(remStart + 3 * step), t: 120 },
      ];

      const truePeaks = [];

      for (let i = 0; i < windows.length; i++) {
        const win = windows[i];
        const args = [
          '-hide_banner',
          '-nostats',
          '-ss', String(win.ss),
          '-t', String(win.t),
          '-i', filePath,
        ];
        if (probe.hasVideo) {
          args.push('-vf', `blackdetect=d=2:pix_th=${blackPixTh},freezedetect=n=0.003:d=2.5`);
        }
        if (probe.hasAudio) {
          args.push('-af', `silencedetect=noise=-50dB:d=${silenceDuration},ebur128=peak=true`);
        }
        args.push('-f', 'null', '-');

        const { stderr } = await runner('ffmpeg', args, timeoutMs);

        const winBlacks = parseBlackdetect(stderr).map(b => ({
          start: Number((b.start + win.ss).toFixed(3)),
          end: Number((b.end + win.ss).toFixed(3)),
          duration: b.duration,
        }));
        const winFreezes = parseFreezedetectUntil(stderr, Math.min(win.t, probe.videoDur - win.ss)).map(f => ({
          start: Number((f.start + win.ss).toFixed(3)),
          end: Number((f.end + win.ss).toFixed(3)),
          duration: f.duration,
        }));
        const silenceResult = parseSilencedetectUntil(
          stderr,
          Math.min(win.t, audioDuration - win.ss)
        );
        silenceIncomplete = silenceIncomplete || silenceResult.incomplete;
        const winSilences = silenceResult.silences.map(s => ({
          start: Number((s.start + win.ss).toFixed(3)),
          end: Number((s.end + win.ss).toFixed(3)),
          duration: s.duration,
        }));

        blacks.push(...winBlacks);
        freezes.push(...winFreezes);
        silences.push(...winSilences);

        if (i === 0) {
          lufs = parseIntegratedLufs(stderr);
        }
        const tp = parseTruePeak(stderr);
        if (tp !== null && Number.isFinite(tp)) {
          truePeaks.push(tp);
        }
      }

      if (truePeaks.length > 0) {
        truePeak = Math.max(...truePeaks);
      }
    }

    // 3. فحص توازن القنوات إذا طُلب ستيريو
    let balanceDb = null;
    if (expect.stereo && probe.hasAudio) {
      try {
        balanceDb = await balanceFn(filePath, { seconds: 120 });
      } catch (err) {
        throw new Error(err && err.message ? err.message : 'لم يكتمل فحص توازن الصوت.');
      }
    }

    // 4. تجميع المقاييس وتقييم النتائج
    const metrics = {
      videoDur: probe.videoDur,
      audioDur: probe.audioDur,
      formatDur: probe.formatDur,
      width: probe.width,
      height: probe.height,
      hasAudio: probe.hasAudio,
      hasVideo: probe.hasVideo,
      lufs,
      truePeak,
      balanceDb,
      blacks,
      freezes,
      silences,
    };

    const evalResult = evaluateQC(metrics, expect);
    if (silenceIncomplete && !expect.silent) {
      evalResult.ok = false;
      evalResult.fatal.push('لم يكتمل فحص الصمت: تعذّر تحديد نهاية فترة الصمت.');
    }

    return {
      ok: evalResult.ok,
      fatal: evalResult.fatal,
      warnings: evalResult.warnings,
      metrics,
      checkedAt,
    };
  } catch (err) {
    return {
      ok: false,
      fatal: [`تعذّر فحص الفيديو: ${err.message}`],
      warnings: [],
      metrics: {},
      checkedAt,
    };
  }
}

module.exports = {
  parseProbe,
  parseBlackdetect,
  parseFreezedetect,
  parseSilencedetect,
  parseTruePeak,
  evaluateQC,
  qcVideo,
  measureFileLufs,
  parseIntegratedLufs,
  measureChannelBalance,
  parseChannelRms,
  run,
  ffprobeDuration,
};
