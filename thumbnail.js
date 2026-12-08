// توليد صور مصغّرة مرشّحة (Thumbnail Candidates) محلياً بدون أي تكلفة أو API خارجي —
// الرافعة الأكبر لمعدل النقر (CTR): المشاهد بيشوف الصورة المصغرة قبل الفيديو، واليوتيوب بيختار
// فريم عشوائي بدون هالميزة. البرنامج بيولّد عدة مرشحات بتراكيب مختلفة والخيارات بتروح للمستخدم ليختار.
//
// أمان — العنوان جاي من بحث Gemini أو صفحات ويب، يعني **نص غير موثوق**:
// نفس الحماية المشددة المعتمدة بـ cards.js و assemble.js:
//   1. النص بينكتب بملف مؤقت ويُمرَّر بـ textfile= — مستحيل يمرق أو ينحقن بسلسلة الفلتر مباشرة.
//   2. expansion=none مفروضة على كل drawtext — بتلغي توسعة %{...} نهائياً.
//   3. تنظيف الملف والمجلد المؤقت بكتلة finally دايماً — حماية من تسريب القرص عند حدوث أي خطأ.
//   4. تقييد مسارات الإخراج عبر path.resolve().startsWith() لمنع أي تسلق مسارات (Path Traversal).
//   5. قياس التباين (signalstats) هو تقريب إحصائي سريع (Heuristic) مو ذكاء اصطناعي للرؤية (Vision AI).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { sanitizeModelText, safeFileBase } = require('./sanitize');
const { ORIENTATION, orientationFor } = require('./config');
const { FONT_PATH, escapeForFilter, safeColor, wrapText } = require('./cards');
const { makeThumbnailHook } = require('./titles');

const FFMPEG_TIMEOUT_MS = 30_000;
const MAX_TITLE_CHARS = 100;

// ثوابت هندسة أبعاد النص لتفادي قص الكلمات عند حواف الإطار وتناسق الحساب مع حجم الخط:
// - AVG_GLYPH_RATIO: متوسط عرض المحرف العربي بخط Dubai (~62% من حجم الخط).
// - SAFE_WIDTH_RATIO: أقصى عرض مسموح للسطر (88% من عرض الإطار) لترك هامش أمان جانبي يمنع التصاق الحروف بالحافة.
const AVG_GLYPH_RATIO = 0.62;
const SAFE_WIDTH_RATIO = 0.88;

/**
 * حساب حجم خط العنوان بناءً على ارتفاع الإطار ليظهر كبيراً ومقروءاً في خلاصات المنصات.
 * @param {number} height ارتفاع الإطار بالبكسل
 * @returns {number}
 */
function thumbnailFontSize(height) {
  return Math.round(Number(height) * 0.08);
}

/**
 * حساب أقصى عدد محارف مسموح في السطر لمنع خروج النص عن حواف الإطار (x=(w-text_w)/2 تظل موجبة دائماً).
 * @param {number|object} width عرض الإطار بالبكسل أو كائن الأبعاد
 * @param {number} [height] ارتفاع الإطار بالبكسل
 * @returns {number}
 */
function maxCharsPerLine(width, height) {
  let w = width;
  let h = height;
  if (typeof width === 'object' && width !== null) {
    w = width.width;
    h = width.height;
  }
  const fontSize = thumbnailFontSize(h);
  if (!fontSize || fontSize <= 0) return 6;
  const calculated = Math.floor((Number(w) * SAFE_WIDTH_RATIO) / (fontSize * AVG_GLYPH_RATIO));
  return Math.max(6, calculated);
}

/**
 * حساب هندسة أبعاد النص التكيّفية بناءً على طول الخطّاف وأبعاد الإطار.
 * دالة صرفة تضمن بقاء النص بسطرين كحد أقصى وملء العرض بأمان دون فيض أو تشتيت بصري.
 * @param {string} text نص الخطّاف
 * @param {number|object} width عرض الإطار بالبكسل أو كائن الأبعاد
 * @param {number} [height] ارتفاع الإطار بالبكسل
 * @returns {{ fontSize: number, charsPerLine: number, lines: number }}
 */
function fitTextGeometry(text, width, height) {
  let w = width;
  let h = height;
  if (typeof width === 'object' && width !== null) {
    w = width.width;
    h = width.height;
  }
  const safeW = Math.max(1, Number(w) || 1080);
  const safeH = Math.max(1, Number(h) || 1920);

  const rawStr = typeof text === 'string' ? text : (text ? String(text) : '');
  const normalizedText = rawStr.trim().replace(/\s+/g, ' ');
  const len = normalizedText.length;

  // 1. حساب عدد الأسطر المستهدف: سطر واحد لو الخطّاف قصير جداً (<= 14 محرف)، وإلا سطرين (لا يتجاوز سطرين أبداً)
  const targetLines = len <= 14 ? 1 : 2;

  // 2. حساب عدد المحارف لكل سطر (تجنب القسمة على صفر للنصوص الفارغة)
  const effectiveLen = Math.max(1, len);
  let charsPerLine = Math.ceil(effectiveLen / targetLines);

  // 3. حساب حجم الخط ليملأ 88% من العرض بالضبط مهما كان طوله
  const safeWidth = safeW * SAFE_WIDTH_RATIO;
  const rawFontSize = Math.floor(safeWidth / (charsPerLine * AVG_GLYPH_RATIO));

  // 4. تقييد الحجم بمدى معقول [height * 0.040, height * 0.085]
  const minFontSize = Math.max(1, Math.ceil(safeH * 0.040));
  const maxFontSize = Math.max(minFontSize, Math.floor(safeH * 0.085));

  let fontSize = rawFontSize;
  if (fontSize > maxFontSize) {
    fontSize = maxFontSize;
    // لو انقيّد الحجم بالحدّ الأعلى، أعد حساب charsPerLine من الحجم المقيَّد لضمان اتساق العرض مع الحجم
    charsPerLine = Math.max(1, Math.floor(safeWidth / (fontSize * AVG_GLYPH_RATIO)));
  } else if (fontSize < minFontSize) {
    fontSize = minFontSize;
  }

  return {
    fontSize,
    charsPerLine,
    lines: targetLines,
  };
}

/**
 * حساب هندسة أبعاد وتقسيم نص الصورة المصغّرة مع الالتفاف بحدود كلمات كاملة.
 * دالة صرفة تضمن بقاء النص بسطرين كحد أقصى وملء العرض بأمان دون فيض عن الإطار.
 * @param {string} text نص العنوان أو الخطّاف
 * @param {number|object} width عرض الإطار بالبكسل أو كائن الأبعاد
 * @param {number} [height] ارتفاع الإطار بالبكسل
 * @returns {{ lines: string[], fontSize: number, wrapped: string }}
 */
function layoutThumbnailText(text, width, height) {
  let w = width;
  let h = height;
  if (typeof width === 'object' && width !== null) {
    w = width.width;
    h = width.height;
  }
  const safeW = Math.max(1, Number(w) || 1080);
  const safeH = Math.max(1, Number(h) || 1920);

  const rawStr = typeof text === 'string' ? text : (text ? String(text) : '');
  const normalizedText = rawStr.trim().replace(/\s+/g, ' ');
  const len = normalizedText.length;

  // 1. تنظيف المسافات وتحديد عدد الأسطر المستهدف: سطر واحد لو الطول <= 14، وإلا سطرين
  const targetLines = len <= 14 ? 1 : 2;

  // 2. تجربة عروض الالتفاف من ceil(len/targetLines) صعوداً حتى len واختيار أول عرض يعطي lines <= targetLines
  let chosenLines = null;
  if (len > 0) {
    const startWrap = Math.ceil(len / targetLines);
    for (let c = startWrap; c <= len; c++) {
      const wrappedCandidate = wrapText(normalizedText, c);
      const candidateLines = wrappedCandidate.split('\n');
      if (candidateLines.length <= targetLines) {
        chosenLines = candidateLines;
        break;
      }
    }
    if (!chosenLines) {
      const wrappedCandidate = wrapText(normalizedText, len);
      chosenLines = wrappedCandidate.split('\n');
    }
  } else {
    chosenLines = [''];
  }

  // 3. حساب حجم الخط من أطول سطر فعلي وتقييده بمدى الإطار
  const longestLen = chosenLines.reduce((max, line) => Math.max(max, line.length), 0);
  const safeWidth = safeW * SAFE_WIDTH_RATIO;
  const safeLongestLen = Math.max(1, longestLen);
  const rawFontSize = Math.floor(safeWidth / (safeLongestLen * AVG_GLYPH_RATIO));

  const minFontSize = Math.max(1, Math.ceil(safeH * 0.040));
  const maxFontSize = Math.max(minFontSize, Math.floor(safeH * 0.085));

  let fontSize = rawFontSize;
  if (fontSize > maxFontSize) {
    fontSize = maxFontSize;
  } else if (fontSize < minFontSize) {
    fontSize = minFontSize;
  }

  // لو بعد التقييد بالحد الأدنى تجاوز العرض المسموح، يُخفّض حجم الخط ليدخل بأمان دون النزول تحت 1
  if (longestLen * fontSize * AVG_GLYPH_RATIO > safeWidth) {
    fontSize = Math.max(1, Math.floor(safeWidth / (safeLongestLen * AVG_GLYPH_RATIO)));
    while (fontSize > 1 && longestLen * fontSize * AVG_GLYPH_RATIO > safeWidth) {
      fontSize--;
    }
  }

  // 4. دمج الأسطر بسلسلة wrapped
  return {
    lines: chosenLines,
    fontSize,
    wrapped: chosenLines.join('\n'),
  };
}

// قوالب تركيب العنوان فوق الصورة المصغّرة — كل مرشح بيستخدم تركيباً مختلفاً لضمان خيارات حقيقية
// مع تظليل داكن ملازم للنص عبر خاصية الصندوق المدمجة بـ drawtext وتوسيع الخط ليظهر بوضوح
const COMPOSITIONS = [
  {
    id: 'lower_third',
    name: 'الثلث السفلي',
    description: 'نص عريض بالثلث السفلي مع تظليل داكن بالأسفل لإبراز العنوان فوق المشهد',
    fontColor: 'white',
    getY: () => 'h-text_h-round(h*0.10)',
  },
  {
    id: 'middle',
    name: 'الوسط الذهبي',
    description: 'نص لافت بوسط الصورة بلون ذهبي مع تظليل شريطي أفقي لتوجيه العين للمركز',
    fontColor: '0xFFD700',
    getY: () => '(h-text_h)/2',
  },
  {
    id: 'upper_third',
    name: 'الثلث العلوي',
    description: 'نص أبيض عريض بالثلث العلوي مع تظليل داكن من الأعلى لترك وسط المشهد واضحاً',
    fontColor: 'white',
    getY: () => 'round(h*0.10)',
  },
];

function run(cmd, args, timeoutMs = FFMPEG_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 1024 * 1024 * 50, timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        const timedOut = err.killed && err.signal;
        const msg = timedOut ? `${cmd} تعدّى الوقت المسموح (${timeoutMs / 1000}ث) وانقتل` : (stderr || err.message);
        return reject(new Error(`${cmd} فشل:\n${msg}`));
      }
      resolve({ stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

/** استخراج مدة الفيديو بالثواني عبر ffprobe بنفس أسلوب assemble.js */
async function ffprobeDuration(file) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file,
  ], FFMPEG_TIMEOUT_MS);
  const seconds = parseFloat(stdout.trim());
  if (!seconds || Number.isNaN(seconds)) {
    throw new Error(`ما قدرنا نحدد مدة ملف الفيديو: ${file}`);
  }
  return seconds;
}

/** يستخرج أبعاد الاتجاه (العرض والارتفاع) سواء كان المدخل اسماً أو كائناً صريحاً. */
function resolveDimensions(orientation) {
  if (orientation && typeof orientation === 'object' && orientation.width > 0 && orientation.height > 0) {
    return orientation;
  }
  return orientationFor(orientation || ORIENTATION);
}

/**
 * حساب نقاط زمنية موزعة بانتظام عبر مدة الفيديو مع تفادي البداية والنهاية.
 * دالة صرفة قابلة للاختبار بلا تشغيل ffmpeg.
 * @param {number} duration مدة الفيديو بالثواني
 * @param {number} [count=3] عدد المرشحات المطلوبة
 * @returns {number[]} مصفوفة طوابع زمنية بالثواني
 */
function computeCandidateTimestamps(duration, count = 3) {
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0) return [];
  const n = count === undefined ? 3 : parseInt(count, 10);
  if (!Number.isFinite(n) || n <= 0) return [];

  // هامش أمان لتفادي شاشات التلاشي والانتقال بأول وآخر الفيديو (Transition frames)
  let margin = Math.min(1.5, Math.max(0.05, dur * 0.08));
  let start = margin;
  let end = dur - margin;
  if (end <= start) {
    start = dur * 0.05;
    end = dur * 0.95;
  }

  const span = end - start;
  if (n === 1) {
    return [Number(((start + end) / 2).toFixed(3))];
  }

  const timestamps = [];
  for (let i = 0; i < n; i++) {
    const t = start + ((i + 0.5) / n) * span;
    timestamps.push(Number(t.toFixed(3)));
  }
  return timestamps;
}

/**
 * توليد مجموعات طوابع زمنية متنافسة لكل مرشح لاختيار الإطار الأغنى بصرياً.
 * دالة صرفة قابلة للاختبار بلا تشغيل ffmpeg.
 * @param {number} duration
 * @param {number} [count=3]
 * @param {number} [probesPerBin=2]
 * @returns {number[][]}
 */
function generateProbeTimestamps(duration, count = 3, probesPerBin = 2) {
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0) return [];
  const n = count === undefined ? 3 : parseInt(count, 10);
  if (!Number.isFinite(n) || n <= 0) return [];
  const p = Math.max(1, parseInt(probesPerBin, 10) || 2);

  let margin = Math.min(1.5, Math.max(0.05, dur * 0.08));
  let start = margin;
  let end = dur - margin;
  if (end <= start) {
    start = dur * 0.05;
    end = dur * 0.95;
  }

  const span = end - start;
  const binSize = span / n;
  const bins = [];

  for (let i = 0; i < n; i++) {
    const binStart = start + i * binSize;
    const probes = [];
    for (let j = 0; j < p; j++) {
      const t = binStart + ((j + 1) / (p + 1)) * binSize;
      probes.push(Number(t.toFixed(3)));
    }
    bins.push(probes);
  }
  return bins;
}

/**
 * يستخرج الانحراف المعياري للإضاءة (YSTDEV) من مخرجات ffmpeg/signalstats.
 * دالة صرفة قابلة للاختبار بلا تشغيل ffmpeg.
 * قيمة أعلى = تباين بصري وتفاصيل أكتر، قيمة منخفضة = مشهد معتم أو باهت أو مسطح.
 * ملاحظة: هذا مجرد تقريب إحصائي سريع (Heuristic) وليس ذكاءً اصطناعياً للرؤية (Vision AI).
 * @param {string} output
 * @returns {number}
 */
function parseLumaStandardDeviation(output) {
  if (!output || typeof output !== 'string') return 0;
  const match = output.match(/lavfi\.signalstats\.YSTDEV=([0-9.]+)/i) ||
                output.match(/YSTDEV[:=]\s*([0-9.]+)/i);
  return match ? parseFloat(match[1]) : 0;
}

/**
 * اختيار الطابع الزمني الأعلى تبايناً في كل قسم زمني.
 * دالة صرفة قابلة للاختبار بلا تشغيل ffmpeg.
 * @param {Array<Array<{timestamp: number, score: number}|number>>} scoredBins
 * @returns {number[]}
 */
function selectBestTimestampPerBin(scoredBins) {
  if (!Array.isArray(scoredBins) || scoredBins.length === 0) return [];
  const selected = [];

  for (const bin of scoredBins) {
    if (!Array.isArray(bin) || bin.length === 0) continue;
    let best = bin[0];
    for (let i = 1; i < bin.length; i++) {
      const curScore = Number(bin[i]?.score ?? 0);
      const bestScore = Number(best?.score ?? 0);
      if (curScore > bestScore) {
        best = bin[i];
      }
    }
    const chosenTime = (typeof best === 'object' && best !== null && best.timestamp !== undefined)
      ? best.timestamp
      : best;
    selected.push(Number(Number(chosenTime).toFixed(3)));
  }
  return selected;
}

/**
 * بناء سلسلة فلتر ffmpeg لتوليد الصورة المصغّرة — دالة صرفة قابلة للاختبار بدون ffmpeg.
 * تتضمن قص وتكبير الفيديو للأبعاد المحددة، تظليل تباين ملازم للنص (box=1)، و drawtext آمن مع expansion=none.
 * خط العنوان كبير وبارز يتناسب مع ارتفاع الإطار ليُقرأ بوضوح في خلاصات المنصات.
 * @param {string|object} textFile مسار ملف النص المؤقت أو كائن إعدادات
 * @param {number} [compositionIndex=0] مؤشر نمط التركيب (0, 1, 2)
 * @param {string|object} [orientation=ORIENTATION] الاتجاه المطلوب
 * @returns {string}
 */
function buildThumbnailFilter(textFile, compositionIndex = 0, orientation = ORIENTATION, customFontSize = null) {
  let compIdx = compositionIndex;
  let orient = orientation;
  let file = textFile;
  let explicitFontSize = customFontSize;

  if (typeof textFile === 'object' && textFile !== null) {
    compIdx = textFile.compositionIndex ?? 0;
    orient = textFile.orientation ?? ORIENTATION;
    file = textFile.textFile;
    if (textFile.fontSize !== undefined) {
      explicitFontSize = textFile.fontSize;
    }
  }

  const dims = resolveDimensions(orient);
  const { width, height } = dims;
  const idx = Math.abs(parseInt(compIdx, 10) || 0) % COMPOSITIONS.length;
  const comp = COMPOSITIONS[idx];

  // استخراج حجم الخط التكيّفي المشتق من هندسة النص، أو الرجوع للحجم الافتراضي
  let fontSize;
  if (typeof explicitFontSize === 'number' && explicitFontSize > 0) {
    fontSize = Math.round(explicitFontSize);
  } else if (typeof explicitFontSize === 'string' && explicitFontSize.trim()) {
    fontSize = fitTextGeometry(explicitFontSize, width, height).fontSize;
  } else if (explicitFontSize && typeof explicitFontSize === 'object' && explicitFontSize.fontSize) {
    fontSize = Math.round(explicitFontSize.fontSize);
  } else {
    let textFromDisk = '';
    if (typeof file === 'string' && fs.existsSync(file)) {
      try {
        textFromDisk = fs.readFileSync(file, 'utf8').trim();
      } catch {
        textFromDisk = '';
      }
    }
    if (textFromDisk) {
      fontSize = fitTextGeometry(textFromDisk, width, height).fontSize;
    } else {
      fontSize = thumbnailFontSize(height);
    }
  }

  const lineSpacing = Math.round(fontSize * 0.25);
  const borderWidth = Math.max(6, Math.round(fontSize * 0.12));
  // حشوة صندوق التظليل المدمج مشتقة من حجم الخط (40%) لملازمة النص مهما تغيّر عدد الأسطر
  const boxBorderWidth = Math.round(fontSize * 0.40);

  const scaleCrop = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
  const textOverlay = `drawtext=fontfile='${escapeForFilter(FONT_PATH)}'` +
    `:textfile='${escapeForFilter(file || '')}'` +
    ':expansion=none' +
    `:fontcolor=${comp.fontColor}` +
    `:fontsize=${fontSize}` +
    `:line_spacing=${lineSpacing}` +
    ':box=1' +
    ':boxcolor=black@0.55' +
    `:boxborderw=${boxBorderWidth}` +
    `:borderw=${borderWidth}` +
    ':bordercolor=black' +
    `:x=(w-text_w)/2:y=${comp.getY()}`;

  return [scaleCrop, textOverlay].join(',');
}

/** قياس تباين الإضاءة لإطار محدد عبر ffmpeg signalstats */
async function measureLumaVariance(videoPath, timestamp) {
  try {
    const { stdout, stderr } = await run('ffmpeg', [
      '-ss', String(timestamp),
      '-i', videoPath,
      '-vframes', '1',
      '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YSTDEV',
      '-f', 'null', '-',
    ], 10_000);
    return parseLumaStandardDeviation(stdout + '\n' + stderr);
  } catch {
    return 0; // في حال الفشل، نرجع صفراً دون إيقاف باقي المرشحات
  }
}

/**
 * توزيع العينات بالتساوي عبر مقاطع أو صور المصدر المتعددة بدلاً من التجمع على المصدر الأول فقط.
 * دالة صرفة قابلة للاختبار بلا ffmpeg.
 * @param {string[]} sources قائمة مسارات المصادر
 * @param {number} [count=3] عدد المرشحات المطلوبة
 * @returns {string[]}
 */
function spreadSources(sources, count = 3) {
  if (!Array.isArray(sources) || sources.length === 0) return [];
  const n = Math.max(1, parseInt(count, 10) || 3);
  if (sources.length === 1) {
    return Array(n).fill(sources[0]);
  }
  const result = [];
  for (let i = 0; i < n; i++) {
    const idx = sources.length >= n
      ? Math.min(sources.length - 1, Math.floor(i * sources.length / n))
      : i % sources.length;
    result.push(sources[idx]);
  }
  return result;
}

/**
 * تخطيط مهام توليد الصور المصغرة مع تحديد المصادر النظيفة أو الرجوع للفيديو المكتمل.
 * دالة صرفة قابلة للاختبار بلا تشغيل ffmpeg.
 * @param {object} options
 * @returns {object}
 */
function planThumbnailJobs(options = {}) {
  const {
    sourcePaths,
    clipPaths,
    imagePaths,
    sources,
    videoPath,
    count = 3,
    duration = 30,
  } = options;

  const rawSources = (Array.isArray(sourcePaths) && sourcePaths.length > 0)
    ? sourcePaths
    : ((Array.isArray(clipPaths) && clipPaths.length > 0)
      ? clipPaths
      : ((Array.isArray(imagePaths) && imagePaths.length > 0)
        ? imagePaths
        : ((Array.isArray(sources) && sources.length > 0) ? sources : null)));

  const numCandidates = Math.max(1, parseInt(count, 10) || 3);
  const isImageFile = f => typeof f === 'string' && /\.(png|jpe?g|webp|bmp)$/i.test(f);

  if (rawSources && rawSources.length > 0) {
    const chosenSources = spreadSources(rawSources, numCandidates);
    const jobs = chosenSources.map((src, i) => ({
      source: src,
      isImage: isImageFile(src),
      compositionIndex: i,
      timestamp: isImageFile(src) ? null : 1.0,
    }));
    return {
      jobs,
      hasBurnedInCaptions: false,
      captionContaminated: false,
      isFallback: false,
      targetSources: chosenSources,
    };
  }

  // مسار الرجوع للفيديو المكتمل — موسوم صراحة باحتمال احتوائه على ترجمات محروقة
  const timestamps = computeCandidateTimestamps(duration, numCandidates);
  const fallbackJobs = timestamps.map((ts, i) => ({
    source: videoPath,
    isImage: false,
    compositionIndex: i,
    timestamp: ts,
  }));

  return {
    jobs: fallbackJobs,
    hasBurnedInCaptions: true,
    captionContaminated: true,
    isFallback: true,
    warning: 'قد تحتوي الصور المصغّرة على ترجمات محروقة لأنها مولّدة من الفيديو النهائي كمسار احتياطي',
    targetSources: [videoPath],
  };
}

/**
 * بناء مصفوفة وسائط أمر ffmpeg لاستخراج الإطار وتركيب العنوان — دالة صرفة قابلة للاختبار.
 * @param {object} params
 * @returns {{ cmd: string, args: string[], vf: string, inputPath: string }}
 */
function buildThumbnailCommand({
  inputPath,
  timestamp,
  textFile,
  compositionIndex = 0,
  orientation = ORIENTATION,
  outPath,
  isImage = false,
}) {
  const vf = buildThumbnailFilter(textFile, compositionIndex, orientation);
  const args = ['-y'];
  if (!isImage && timestamp !== null && timestamp !== undefined && Number(timestamp) >= 0) {
    args.push('-ss', String(timestamp));
  }
  args.push('-i', inputPath);
  args.push('-frames:v', '1');
  args.push('-vf', vf);
  if (outPath) {
    args.push(outPath);
  }
  return { cmd: 'ffmpeg', args, vf, inputPath };
}

/**
 * يولّد صوراً مصغّرة مرشّحة (PNG) مع عنوان ترويجي كبير وبارز.
 * يقبل المصادر النظيفة (clipPaths/imagePaths) لتفادي تراكب الترجمات المحروقة،
 * ويعتمد مسار الفيديو المكتمل كـ fallback موسوم صراحة بالتحذير عند غياب المصادر.
 * @param {object|string} optionsOrVideoPath خيارات التوليد أو مسار الفيديو
 * @param {string} [maybeTitle] عنوان الفيديو
 * @param {string} [maybeOutDir] مجلد الإخراج
 * @param {number} [maybeCount=3] عدد الصور المطلوبة
 * @param {string|object} [maybeOrientation=ORIENTATION] اتجاه العرض
 * @returns {Promise<string[]>} مسارات ملفات PNG الناتجة مع خصائص توثيق حالة الترجمة
 */
async function makeThumbnails(optionsOrVideoPath, maybeTitle, maybeOutDir, maybeCount, maybeOrientation) {
  let opts = {};
  if (typeof optionsOrVideoPath === 'string') {
    opts = {
      videoPath: optionsOrVideoPath,
      title: maybeTitle,
      outDir: maybeOutDir,
      count: maybeCount,
      orientation: maybeOrientation,
    };
  } else if (optionsOrVideoPath && typeof optionsOrVideoPath === 'object') {
    opts = optionsOrVideoPath;
  }

  const {
    videoPath,
    sourcePaths,
    clipPaths,
    imagePaths,
    sources,
    title,
    hook,
    outDir,
    count = 3,
    orientation = ORIENTATION,
    skipScoring = false,
  } = opts;

  const rawSources = (Array.isArray(sourcePaths) && sourcePaths.length > 0)
    ? sourcePaths
    : ((Array.isArray(clipPaths) && clipPaths.length > 0)
      ? clipPaths
      : ((Array.isArray(imagePaths) && imagePaths.length > 0)
        ? imagePaths
        : ((Array.isArray(sources) && sources.length > 0) ? sources : null)));

  // التحقق من وجود ملفات المصادر النظيفة على القرص
  const cleanSources = rawSources ? rawSources.filter(p => typeof p === 'string' && fs.existsSync(p)) : [];
  const isFallback = cleanSources.length === 0;

  if (isFallback) {
    if (!videoPath || typeof videoPath !== 'string') {
      throw new Error('مسار الفيديو مطلوب لتوليد الصور المصغّرة عند غياب المصادر النظيفة');
    }
    if (!fs.existsSync(videoPath)) {
      throw new Error(`ملف الفيديو غير موجود: ${videoPath}`);
    }
  }

  const numCandidates = Math.max(1, parseInt(count, 10) || 3);
  const dims = resolveDimensions(orientation);
  const baseFolder = videoPath ? path.dirname(videoPath) : (cleanSources[0] ? path.dirname(cleanSources[0]) : process.cwd());
  const targetOutDir = path.resolve(outDir || path.join(baseFolder, 'thumbnails'));
  fs.mkdirSync(targetOutDir, { recursive: true });

  const rawTitle = title || (videoPath ? path.basename(videoPath, path.extname(videoPath)) : 'thumbnail');
  const hookText = (typeof hook === 'string' && hook.trim())
    ? hook.trim()
    : makeThumbnailHook({ title: rawTitle, lang: opts.lang });
  const cleanTitle = sanitizeModelText(hookText, MAX_TITLE_CHARS);
  const textLayout = layoutThumbnailText(cleanTitle, dims.width, dims.height);
  const wrappedTitle = textLayout.wrapped;

  let tempDir = null;
  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vidthumb-'));
    const textFile = path.join(tempDir, 'title.txt');
    fs.writeFileSync(textFile, wrappedTitle, 'utf8');

    const baseName = safeFileBase(cleanTitle || 'thumbnail', 'thumbnail');
    const outputPaths = [];

    if (!isFallback) {
      // استخراج الإطارات من المصادر النظيفة وتوزيعها بالتساوي
      const chosenSources = spreadSources(cleanSources, numCandidates);
      for (let i = 0; i < chosenSources.length; i++) {
        const src = chosenSources[i];
        const isImg = /\.(png|jpe?g|webp|bmp)$/i.test(src);
        let timestamp = 1.0;

        if (!isImg) {
          try {
            const dur = await ffprobeDuration(src);
            timestamp = Math.max(0.1, Math.min(dur - 0.1, dur * 0.4));
          } catch {
            timestamp = 0.5;
          }
        }

        const fileName = `${baseName}-thumb-${i + 1}.png`;
        const outPath = path.resolve(path.join(targetOutDir, fileName));

        const realTargetDir = fs.realpathSync(targetOutDir);
        const targetPrefix = realTargetDir.endsWith(path.sep) ? realTargetDir : realTargetDir + path.sep;
        if (!outPath.startsWith(targetOutDir + path.sep) && outPath !== targetOutDir) {
          throw new Error(`مسار ملف الصورة المصغّرة خرج عن مجلد الإخراج المصرح به: ${outPath}`);
        }

        const tempOutPath = path.join(tempDir, fileName);
        const { args } = buildThumbnailCommand({
          inputPath: src,
          timestamp,
          textFile: { textFile, fontSize: textLayout.fontSize, compositionIndex: i, orientation: dims },
          compositionIndex: i,
          orientation: dims,
          outPath: tempOutPath,
          isImage: isImg,
        });

        await run('ffmpeg', args, FFMPEG_TIMEOUT_MS);

        try {
          const stat = fs.lstatSync(outPath);
          if (stat.isSymbolicLink()) {
            fs.unlinkSync(outPath);
          }
        } catch {
          // الملف غير موجود مسبقاً
        }

        fs.copyFileSync(tempOutPath, outPath);

        const realOutPath = fs.realpathSync(outPath);
        if (!realOutPath.startsWith(targetPrefix) && realOutPath !== realTargetDir) {
          try { fs.unlinkSync(outPath); } catch {}
          throw new Error(`مسار ملف الصورة المصغّرة خرج عن مجلد الإخراج المصرح به: ${realOutPath}`);
        }

        outputPaths.push(outPath);
      }

      outputPaths.hasBurnedInCaptions = false;
      outputPaths.captionContaminated = false;
      outputPaths.isFallback = false;
    } else {
      // مسار الرجوع للفيديو المكتمل (Fallback) مع فحص التباين والوسم الصريح بالتحذير
      const duration = await ffprobeDuration(videoPath);
      let timestamps = [];
      if (skipScoring) {
        timestamps = computeCandidateTimestamps(duration, numCandidates);
      } else {
        try {
          const probeBins = generateProbeTimestamps(duration, numCandidates, 2);
          const scoredBins = [];
          for (const bin of probeBins) {
            const scoredBin = [];
            for (const ts of bin) {
              const score = await measureLumaVariance(videoPath, ts);
              scoredBin.push({ timestamp: ts, score });
            }
            scoredBins.push(scoredBin);
          }
          timestamps = selectBestTimestampPerBin(scoredBins);
        } catch {
          timestamps = computeCandidateTimestamps(duration, numCandidates);
        }
      }

      if (!timestamps || timestamps.length === 0) {
        timestamps = computeCandidateTimestamps(duration, numCandidates);
      }

      for (let i = 0; i < timestamps.length; i++) {
        const fileName = `${baseName}-thumb-${i + 1}.png`;
        const outPath = path.resolve(path.join(targetOutDir, fileName));

        const realTargetDir = fs.realpathSync(targetOutDir);
        const targetPrefix = realTargetDir.endsWith(path.sep) ? realTargetDir : realTargetDir + path.sep;
        if (!outPath.startsWith(targetOutDir + path.sep) && outPath !== targetOutDir) {
          throw new Error(`مسار ملف الصورة المصغّرة خرج عن مجلد الإخراج المصرح به: ${outPath}`);
        }

        const tempOutPath = path.join(tempDir, fileName);
        const { args } = buildThumbnailCommand({
          inputPath: videoPath,
          timestamp: timestamps[i],
          textFile,
          compositionIndex: i,
          orientation: dims,
          outPath: tempOutPath,
          isImage: false,
        });

        await run('ffmpeg', args, FFMPEG_TIMEOUT_MS);

        try {
          const stat = fs.lstatSync(outPath);
          if (stat.isSymbolicLink()) {
            fs.unlinkSync(outPath);
          }
        } catch {
          // الملف غير موجود مسبقاً
        }

        fs.copyFileSync(tempOutPath, outPath);

        const realOutPath = fs.realpathSync(outPath);
        if (!realOutPath.startsWith(targetPrefix) && realOutPath !== realTargetDir) {
          try { fs.unlinkSync(outPath); } catch {}
          throw new Error(`مسار ملف الصورة المصغّرة خرج عن مجلد الإخراج المصرح به: ${realOutPath}`);
        }

        outputPaths.push(outPath);
      }

      outputPaths.hasBurnedInCaptions = true;
      outputPaths.captionContaminated = true;
      outputPaths.isFallback = true;
      outputPaths.warning = 'قد تحتوي الصور المصغّرة على ترجمات محروقة لأنها مولّدة من الفيديو النهائي كمسار احتياطي';
    }

    return outputPaths;
  } finally {
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // تنظيف بأفضل جهد
      }
    }
  }
}

if (require.main === module) {
  const [videoPath, title] = process.argv.slice(2);
  if (!videoPath) {
    console.error('استخدام: node thumbnail.js <videoPath> [title]');
    process.exit(1);
  }
  makeThumbnails({ videoPath, title: title || 'فيديو تجريبي' })
    .then(paths => console.log('✅ تم توليد الصور المصغّرة بنجاح:\n', paths.join('\n')))
    .catch(err => {
      console.error('❌ خطأ:', err.message);
      process.exit(1);
    });
}

module.exports = {
  makeThumbnails,
  computeCandidateTimestamps,
  generateProbeTimestamps,
  selectBestTimestampPerBin,
  parseLumaStandardDeviation,
  buildThumbnailFilter,
  layoutThumbnailText,
  fitTextGeometry,
  thumbnailFontSize,
  maxCharsPerLine,
  resolveDimensions,
  planThumbnailJobs,
  spreadSources,
  buildThumbnailCommand,
  ffprobeDuration,
  measureLumaVariance,
  run,
  COMPOSITIONS,
  MAX_TITLE_CHARS,
  FFMPEG_TIMEOUT_MS,
  AVG_GLYPH_RATIO,
  SAFE_WIDTH_RATIO,
};