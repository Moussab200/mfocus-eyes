// بطاقات نصية مولّدة محلياً (بدون أي API) — تُستخدم بوضع العرض التجريبي، وكـ fallback آمن
// لو فشل جلب صور حقيقية (Pexels أو فحص الرؤية) عشان ما نخسر السكربت والصوت الجاهزين مسبقاً.
// لا اعتماد على fontconfig (بيفشل بصمت لو مش معدّ على الجهاز) — نحدد ملف الخط صراحة.
//
// أمان — النص هون جاي من موضوع/حقائق الترند، يعني **من صفحات ويب عبر بحث Gemini**، مو موثوق:
// التطبيق الأول كان بيحقن النص داخل `text='...'` بسلسلة الفلتر. مُختبر لايف: باك-سلاش واحد
// بآخر النص (`abc\`) بيهرّب علامة الاقتباس المغلقة، فينبلع باقي خيارات الفلتر كنص —
// النتيجة كانت خط أسود بدل أبيض لأن `fontcolor=white` انبلع. كمان `%{...}` كانت تتوسّع فعلياً
// (`%{pts}` ظهرت `0.000000`). الحل المعتمد هون بيلغي الصنف كله بدل ما يلاحق محارف:
//   1. النص بينكتب بملف مؤقت ويُمرَّر بـ `textfile=` — فما بيمرق أبداً بسلسلة الفلتر
//   2. `expansion=none` بيوقف توسعة `%{...}` نهائياً
// أي تعديل جاي لازم يحافظ على الاثنين معاً.

const fs = require('fs');

const path = require('path');
const { execFile } = require('child_process');
const { sanitizeModelText } = require('./sanitize');
const { ORIENTATION, orientationFor } = require('./config');

const FONT_PATH = 'C:/Windows/Fonts/tahoma.ttf'; // خط عربي موجود افتراضياً بكل ويندوز
// لوحة كحلية داكنة متناسقة مع هوية البرنامج البصرية (#0a0c14 و #141828) — بدون أي أخضر
const DEFAULT_COLORS = ['0x0A0C14', '0x141828', '0x17203F', '0x0F1220', '0x1B2033'];
const MAX_CARD_CHARS = 200;
const MAX_CARD_SIDE = 8192;
const MAX_CARD_PIXELS = 8192 * 4320;
const MAX_SOURCE_TEXTS = 128;
const MAX_SOURCE_CHARS = 65_536;
const FFMPEG_TIMEOUT_MS = 30_000;

// أبعاد كاروسيل إنستغرام 4:5 (1080x1350) للمنشورات متعددة الصور
const INSTAGRAM_CAROUSEL_ORIENTATION = Object.freeze({ width: 1080, height: 1350, label: 'كاروسيل إنستغرام 4:5' });
const CAROUSEL_CTA_TEXTS = {
  // بدون إيموجي: خط drawtext أحادي اللون ما فيه رمز النجمة، وكان يظهر كمربع فارغ (tofu) — مقاس بلقطة حقيقية
  ar: 'احفظ وتابعنا لمزيد',
  en: 'Save and follow for more',
};

/**
 * اختيار لون الخلفية بتدوير لوحة الألوان حسب الفهرس (0 إلى N-1).
 */
function getCardColor(index, colors = DEFAULT_COLORS) {
  const palette = (Array.isArray(colors) && colors.length > 0) ? colors : DEFAULT_COLORS;
  return palette[Math.abs(index) % palette.length];
}

/** مسار داخل سلسلة فلتر ffmpeg: السلاش بدل الباك-سلاش، وتهريب النقطتين تبع حرف السواقة. */
function escapeForFilter(p) {
  // الاقتباس يمر بطبقتَي تحليل: سلسلة الفلاتر ثم خيارات drawtext.
  return p.replace(/\\/g, '/').replace(/:/g, '\\:')
    .replace(/'/g, String.raw`'\\\''`);
}

/** لون خلفية صالح فقط (0xRRGGBB) — القيمة داخلية، بس منتحقق منها لأنها بتدخل سلسلة الفلتر. */
function safeColor(color) {
  return /^0x[0-9a-fA-F]{6}$/.test(String(color)) ? String(color) : DEFAULT_COLORS[0];
}

/**
 * يقسّم النص لأسطر متوازنة عشان ما يفيض برّا حدود العرض العمودي (1080px).
 */
function wrapText(text, maxCharsPerLine = 24) {
  const lines = [];
  for (const rawLine of String(text).split('\n')) {
    const words = rawLine.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let cur = '';
    for (const w of words) {
      if (!cur) {
        cur = w;
      } else if ((cur + ' ' + w).length <= maxCharsPerLine) {
        cur += ' ' + w;
      } else {
        lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
  }
  return lines.join('\n');
}

/** يستخرج أبعاد الاتجاه (العرض والارتفاع) سواء كان المدخل اسماً أو كائناً صريحاً. */
function resolveDimensions(orientation) {
  const dimensions = orientation && typeof orientation === 'object'
    ? orientation
    : orientationFor(orientation || ORIENTATION);
  if (!dimensions ||
      !Number.isSafeInteger(dimensions.width) || !Number.isSafeInteger(dimensions.height) ||
      dimensions.width <= 0 || dimensions.height <= 0 ||
      dimensions.width > MAX_CARD_SIDE || dimensions.height > MAX_CARD_SIDE ||
      dimensions.width * dimensions.height > MAX_CARD_PIXELS) {
    throw new RangeError('أبعاد البطاقة غير صالحة أو كبيرة جداً.');
  }
  return dimensions;
}

// استيراد كسول لدالة تخطيط العنوان المصغر لتفادي الاعتماد الدائري عند الحاجة
let _layoutThumbnailText = null;
function getLayoutThumbnailText() {
  if (!_layoutThumbnailText) {
    try {
      _layoutThumbnailText = require('./thumbnail').layoutThumbnailText;
    } catch {
      _layoutThumbnailText = null;
    }
  }
  return _layoutThumbnailText;
}

// حساب أسوأ موقع سفلي محتمل لصندوق الخطاف النصي (3 أسطر) بالاعتماد على ثوابت thumbnail.js و assemble.js
function computeHookWorstCaseBottom(height) {
  const safeH = Math.max(1, Number(height) || 1920);
  const hookY = Math.round(safeH * 0.20);
  // سقف حجم خط المصغّرة من thumbnail.js هو 8.5% من الارتفاع وحجم خط الخطاف 75% منه
  const maxThumbFs = Math.floor(safeH * 0.085);
  const hookFs = Math.round(maxThumbFs * 0.75);
  const hookLs = Math.round(hookFs * 0.2);
  const hookBoxW = Math.round(hookFs * 0.35);
  const hookLines = 3;
  const hookTextH = hookLines * hookFs + (hookLines - 1) * hookLs;
  return hookY + hookTextH + hookBoxW;
}

// حساب الأبعاد الهندسية الدقيقة لعناصر البطاقة النصية لتفادي أي تداخل مع خطاف الفيديو
function computeCardGeometry(textOrLines = 1, orientation = ORIENTATION) {
  const { width, height } = resolveDimensions(orientation);
  const maxChars = Math.round(width * 24 / 1080);
  let lineCount = 1;
  if (typeof textOrLines === 'number') {
    lineCount = Math.max(1, Math.round(textOrLines));
  } else if (typeof textOrLines === 'string') {
    if (textOrLines.includes('\n')) {
      lineCount = Math.max(1, textOrLines.split('\n').filter(l => l.length > 0).length);
    } else {
      const wrapped = wrapText(sanitizeModelText(textOrLines, MAX_CARD_CHARS), maxChars);
      lineCount = Math.max(1, wrapped.split('\n').filter(l => l.length > 0).length);
    }
  } else if (textOrLines && typeof textOrLines === 'object') {
    if (typeof textOrLines.lines === 'number') {
      lineCount = Math.max(1, Math.round(textOrLines.lines));
    } else if (typeof textOrLines.text === 'string') {
      const wrapped = wrapText(sanitizeModelText(textOrLines.text, MAX_CARD_CHARS), maxChars);
      lineCount = Math.max(1, wrapped.split('\n').filter(l => l.length > 0).length);
    }
  }

  const hookWorstCaseBottom = computeHookWorstCaseBottom(height);
  // إزاحة النص للأسفل لضمان تجنب صندوق الخطاف بالكامل مع هامش أمان مريح
  const cardTopFraction = 0.46;
  const cardTopY = Math.round(height * cardTopFraction);
  const margin = cardTopY - hookWorstCaseBottom;
  // منطقة الأمان السفلية للمنصات (ترك 15% من الأسفل فارغة للترجمة وعناصر الواجهة)
  const safeZoneBottom = Math.round(height * 0.85);
  // فاصل ثابت لشريط التمايز تحت آخر سطر نصي بنسبة 3% من ارتفاع الإطار
  const barGap = Math.round(height * 0.03);
  const barHalfHeight = 3;
  const maxTextHeight = safeZoneBottom - cardTopY - barGap - barHalfHeight;

  // حجم الخط الأساسي 70 للإطار العمودي ويتناسب مع الارتفاع للاتجاهات الأخرى
  const baseFontSize = Math.round(70 * height / 1920);
  const spacingRatio = 20 / 70;
  const lineFactor = lineCount + (lineCount > 1 ? spacingRatio * (lineCount - 1) : 0);
  const maxAllowedFontSize = Math.floor(maxTextHeight / lineFactor);
  const fontSize = Math.max(12, Math.min(baseFontSize, maxAllowedFontSize));
  const lineSpacing = lineCount > 1 ? Math.round(fontSize * spacingRatio) : 20;

  const textHeight = lineCount * fontSize + (lineCount - 1) * (lineCount > 1 ? lineSpacing : 0);
  const cardTextBottom = cardTopY + textHeight;
  const barCenterY = cardTextBottom + barGap;
  const barBottom = barCenterY + barHalfHeight;

  return {
    width,
    height,
    lineCount,
    hookWorstCaseBottom,
    cardTopY,
    cardTopFraction,
    margin,
    fontSize,
    lineSpacing,
    textHeight,
    cardTextBottom,
    barGap,
    barCenterY,
    barBottom,
    safeZoneBottom,
  };
}

/**
 * يبني سلسلة فلتر ffmpeg للبطاقة النصية — دالة صرفة قابلة للاختبار بلا ffmpeg.
 * تطبّق عمقاً بصرياً وشريط تمايز بتدرّج الهوية (#4f7dfb → #8b5cf6 → #d946ef) مع نص أبيض متمركز.
 * الأبعاد وموقع العناصر وشريط التمايز محسوبة ديناميكياً حسب الاتجاه (عمودي/أفقي/مربع).
 * @param {string} textFile مسار ملف النص المؤقت
 * @param {string} [color=DEFAULT_COLORS[0]] لون الخلفية الأساسي
 * @param {string|object} [orientation=ORIENTATION] اسم الاتجاه أو كائن الأبعاد
 * @param {string|number|object} [textOrOpts=null] نص البطاقة أو عدد الأسطر أو خياراتها
 * @returns {string}
 */
function buildCardFilter(textFile, color = DEFAULT_COLORS[0], orientation = ORIENTATION, textOrOpts = null) {
  const { width, height } = resolveDimensions(orientation);
  let resolvedTextOrOpts = textOrOpts;
  if (!resolvedTextOrOpts && typeof textFile === 'string') {
    try {
      if (fs.existsSync(textFile)) {
        resolvedTextOrOpts = fs.readFileSync(textFile, 'utf8');
      }
    } catch {
      // الاعتماد على سطر واحد كقيمة افتراضية عند تعذر القراءة
    }
  }
  const geom = computeCardGeometry(resolvedTextOrOpts || 1, orientation);

  const safeBg = safeColor(color);
  const hex = safeBg.slice(2);
  const r0 = parseInt(hex.slice(0, 2), 16);
  const g0 = parseInt(hex.slice(2, 4), 16);
  const b0 = parseInt(hex.slice(4, 6), 16);

  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);

  // شريط التمايز بتدرّج الهوية (#4f7dfb → #8b5cf6 → #d946ef) متمركز تحت النص بفاصل ثابت وارتفاع 6px
  const barHalfWidth = Math.round(width * 120 / 1080);
  const barWidth = barHalfWidth * 2;
  const barLeft = cx - barHalfWidth;
  const barCenterY = geom.barCenterY;

  const inBar = `lte(abs(X-${cx}),${barHalfWidth})*lte(abs(Y-${barCenterY}),3)`;
  const rBar = `79+138*(X-${barLeft})/${barWidth}`;
  const gBar = `125-55*(X-${barLeft})/${barWidth}`;
  const bBar = `251-12*(X-${barLeft})/${barWidth}`;

  // توهّج شعاعي بيضاوي ناعم بالوسط خلف النص يمنح عمقاً بصرياً (يرتفع حتى لون --bg-glow: #17203f)
  const glowRadius = Math.round(width * 700 / 1080);
  const glow = `max(0,1-hypot(X-${cx},(Y-${cy})*0.7)/${glowRadius})`;
  const rBg = `${r0}+13*${glow}`;
  const gBg = `${g0}+20*${glow}`;
  const bBg = `${b0}+43*${glow}`;

  const geqR = `if(${inBar},${rBar},${rBg})`;
  const geqG = `if(${inBar},${gBar},${gBg})`;
  const geqB = `if(${inBar},${bBar},${bBg})`;

  return [
    'format=rgb24',
    `geq=r='${geqR}':g='${geqG}':b='${geqB}'`,
    `drawtext=fontfile='${escapeForFilter(FONT_PATH)}'` +
      `:textfile='${escapeForFilter(textFile)}'` +
      ':expansion=none' +
      `:fontcolor=white:fontsize=${geom.fontSize}:line_spacing=${geom.lineSpacing}:x=(w-text_w)/2:y=round(h*${geom.cardTopFraction})`,
  ].join(',');
}

function makeCard(text, color, outPath, orientation = ORIENTATION) {
  return new Promise((resolve, reject) => {
    let tempDir;
    const cleanup = () => {
      if (!tempDir) return;
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* تنظيف أفضل-جهد */ }
    };

    try {
      const targetPath = path.resolve(outPath);
      const { width, height } = resolveDimensions(orientation);
      const maxChars = Math.round(width * 24 / 1080);
      // النص بيروح لملف، مو لسلسلة الأوامر — هاد يلي بيقفل الحقن من أساسه
      const safeText = wrapText(sanitizeModelText(text, MAX_CARD_CHARS), maxChars);
      // الكتابة بجوار الوجهة تضمن أن النشر بإعادة التسمية يبقى على القرص نفسه.
      tempDir = fs.mkdtempSync(path.join(path.dirname(targetPath), '.vidcard-'));
      const textFile = path.join(tempDir, 'text.txt');
      const outputFile = path.join(tempDir, `card${path.extname(targetPath)}`);
      fs.writeFileSync(textFile, safeText, 'utf8');

      const vf = buildCardFilter(textFile, color, orientation, safeText);

      execFile('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', `color=c=${safeColor(color)}:s=${width}x${height}`,
        '-vf', vf,
        '-frames:v', '1', outputFile,
      ], { timeout: FFMPEG_TIMEOUT_MS }, (err, stdout, stderr) => {
        try {
          if (err) throw new Error(stderr || err.message);
          fs.renameSync(outputFile, targetPath);
          resolve();
        } catch (error) {
          reject(error);
        } finally {
          cleanup();
        }
      });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

const DEFAULT_MAX_WORDS = 9;

// أدوات وكلمات معلقة يُمنع إنهاء أي بطاقة بها لتفادي العبارات المبتورة
const DANGLING_END_WORDS = new Set([
  'في', 'على', 'علي', 'من', 'إلى', 'الى', 'عن', 'مع', 'مو', 'ما', 'لا',
  'أن', 'ان', 'إن', 'إنّ', 'أنّ', 'حتى', 'بعد', 'قبل', 'ثم', 'و',
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'by', 'is', 'are',
]);

function isDanglingEndWord(word) {
  if (!word) return false;
  const clean = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLowerCase();
  if (!clean) return false;
  if (DANGLING_END_WORDS.has(clean)) return true;
  const norm = clean.replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ّ/g, '');
  return DANGLING_END_WORDS.has(norm);
}

function isClosingStartToken(word) {
  if (!word) return true;
  const firstChar = word[0];
  if (/[)\]}»"'”’.,!؟?;؛:\-]/.test(firstChar)) return true;
  if (/^'[a-z]+/i.test(word)) return true;
  return !/[\p{L}\p{N}]/u.test(word);
}

const CONJUNCTIONS_CONTRAST = new Set([
  'و', 'ثم', 'بس', 'لكن', 'ولكن', 'لأن', 'لان', 'بسبب', 'حتى', 'أو', 'او',
  'and', 'but', 'because', 'so', 'while',
]);

function isConjunctionWord(word) {
  if (!word) return false;
  const clean = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLowerCase();
  if (CONJUNCTIONS_CONTRAST.has(clean)) return true;
  const norm = clean.replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي');
  if (CONJUNCTIONS_CONTRAST.has(norm)) return true;
  if (/^و\p{L}{2,}$/u.test(clean)) return true;
  return false;
}

/**
 * فحص الأرقام اللاتينية والمشرقية والفارسية مع فواصل التجميع والفاصل العشري والنسبة المئوية
 */
function isNumberToken(token) {
  if (!token) return false;
  const clean = token.replace(/^[^\p{L}\p{N}%]+|[^\p{L}\p{N}%]+$/gu, '');
  return /^[\d\u0660-\u0669\u06f0-\u06f9]+(?:\u066c[\d\u0660-\u0669\u06f0-\u06f9]+)*(?:[.,\u066b][\d\u0660-\u0669\u06f0-\u06f9]+)?%?$/.test(clean);
}

const ARABIC_UNITS = new Set([
  'كم', 'م', 'سم', 'ملم', 'متر', 'أمتار', 'امتار',
  'كغ', 'كلغ', 'كغم', 'غم', 'غرام', 'جرام', 'كيلو', 'كيلوغرام', 'كيلوجرام',
  'طن', 'أطنان', 'اطنان',
  'لتر', 'لترات', 'مل',
  'سنة', 'سنوات', 'عام', 'أعوام', 'اعوام',
  'قرن', 'قرون',
  'يوم', 'أيام', 'ايام',
  'ساعة', 'ساعات',
  'دقيقة', 'دقائق',
  'ثانية', 'ثواني', 'ثوان',
  'درجة', 'درجات', 'مئوية',
  'دولار', 'دولارات', 'ريال', 'ريالات', 'جنيه', 'جنيهات',
  'مليون', 'ملايين', 'مليار', 'مليارات', 'ترليون', 'ترليونات', 'ألف', 'الاف', 'آلاف',
  'أضعاف', 'اضعاف', 'مرة', 'مرات', '%', 'بالمئة', 'بالمائة',
]);

const UNIT_MODIFIERS = new Set([
  'مربع', 'مربعة', 'مكعب', 'مكعبة',
  'square', 'sq', 'cubic',
]);

const ENGLISH_UNITS = new Set([
  'km', 'm', 'cm', 'mm', 'mi', 'mile', 'miles',
  'kg', 'g', 'mg', 'lb', 'lbs', 'pound', 'pounds', 'ton', 'tons',
  'l', 'ml', 'liter', 'liters', 'litre', 'litres',
  'year', 'years', 'yr', 'yrs',
  'day', 'days',
  'hour', 'hours', 'hr', 'hrs',
  'minute', 'minutes', 'min', 'mins',
  'second', 'seconds', 'sec', 'secs', 's',
  'degree', 'degrees', 'c', 'f',
  'dollar', 'dollars', 'cent', 'cents',
  'thousand', 'million', 'billion', 'trillion', 'k', 'm', 'b',
  'percent', '%', 'times',
]);

function isUnitToken(token) {
  if (!token) return false;
  const clean = token.replace(/[^\p{L}\p{N}%]/gu, '').toLowerCase();
  return ARABIC_UNITS.has(clean) || ENGLISH_UNITS.has(clean);
}

function isUnitModifierToken(token) {
  if (!token) return false;
  const clean = token.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  return UNIT_MODIFIERS.has(clean);
}

function getForbiddenSplits(words) {
  const forbidden = new Set();
  for (let i = 0; i < words.length - 1; i++) {
    if (isNumberToken(words[i])) {
      if (isUnitToken(words[i + 1])) {
        forbidden.add(i + 1);
        if (i + 2 < words.length && isUnitModifierToken(words[i + 2])) {
          forbidden.add(i + 2); // e.g. "9 كم مربع"
        } else if (i + 2 < words.length && isUnitToken(words[i + 2])) {
          forbidden.add(i + 2); // e.g. "8 آلاف سنة"
          if (i + 3 < words.length && isUnitModifierToken(words[i + 3])) {
            forbidden.add(i + 3);
          }
        }
      }
    }
  }
  return forbidden;
}

function validateCardSources(texts, additionalSources = 0) {
  if (texts.length + additionalSources > MAX_SOURCE_TEXTS ||
      texts.some(t => typeof t === 'string' && t.length > MAX_SOURCE_CHARS)) {
    throw new RangeError('نصوص البطاقات أكبر من الحد المسموح.');
  }
}

function cleanCardInput(raw) {
  if (typeof raw !== 'string') return '';
  let s = sanitizeModelText(raw, MAX_CARD_CHARS);
  s = s.replace(/<[^>]*>/g, '').replace(/[<>]/g, '');
  s = s.replace(/\b(?:https?:\/\/|www\.)\S*/gi, '').replace(/\bhttps?\b/gi, '');
  return s.replace(/[^\S\r\n]+/g, ' ').trim();
}

function splitIntoSentences(text) {
  if (!text) return [];
  // تقسيم على نهايات الجمل فقط (. ! ؟ ?) دون فواصل أشباه الجمل
  const parts = text.split(/(?:\r?\n)+|(?<![\d\u0660-\u0669\u06f0-\u06f9])[.!؟?]+|[.!؟?]+(?![\d\u0660-\u0669\u06f0-\u06f9])/gu);
  return parts
    .map(p => p.trim())
    .filter(p => p.length > 0);
}

function mergeOneWordSentences(sentences) {
  if (sentences.length <= 1) return sentences;
  const result = [];
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i].trim();
    if (!s) continue;
    const words = s.split(/\s+/).filter(Boolean);
    if (words.length === 1) {
      if (i + 1 < sentences.length) {
        sentences[i + 1] = s + ' ' + sentences[i + 1];
      } else if (result.length > 0) {
        result[result.length - 1] = result[result.length - 1] + ' ' + s;
      } else {
        result.push(s);
      }
    } else {
      result.push(s);
    }
  }
  return result;
}

/**
 * تجزئة جملة طويلة وفق أولويات القطع ومنع التعليق
 */
function chunkSentence(sentence, maxWords) {
  const words = sentence.split(/\s+/).filter(Boolean);
  const N = words.length;
  if (N <= maxWords) return [sentence.trim()];

  const forbidden = getForbiddenSplits(words);

  function findBestSplit(start, end) {
    const len = end - start;
    if (len <= maxWords) return null;

    const K = Math.ceil(len / maxWords);
    const target = Math.round(len / K);
    const midIdx = start + target;

    const validCandidates = [];

    for (let p = start + 2; p <= end - 2; p++) {
      if (forbidden.has(p)) continue;
      if (isDanglingEndWord(words[p - 1])) continue;
      if (isClosingStartToken(words[p])) continue;

      let tier = 3;
      if (/[،,;؛:—\-]$/.test(words[p - 1])) {
        tier = 1;
      } else if (isConjunctionWord(words[p])) {
        tier = 2;
      }

      const dist = Math.abs(p - midIdx);
      validCandidates.push({ p, tier, dist });
    }

    if (validCandidates.length === 0) {
      if (len <= maxWords + 4) {
        return null;
      }
      for (let p = start + 2; p <= end - 2; p++) {
        if (forbidden.has(p)) continue;
        const dist = Math.abs(p - midIdx);
        validCandidates.push({ p, tier: 4, dist });
      }
      if (validCandidates.length === 0) return null;
    }

    validCandidates.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return a.dist - b.dist;
    });

    return validCandidates[0].p;
  }

  function splitRange(start, end) {
    const len = end - start;
    if (len <= maxWords) {
      return [words.slice(start, end).join(' ')];
    }

    const splitP = findBestSplit(start, end);
    if (splitP === null) {
      return [words.slice(start, end).join(' ')];
    }

    const left = splitRange(start, splitP);
    const right = splitRange(splitP, end);
    return left.concat(right);
  }

  return splitRange(0, N);
}

/**
 * معالجة نص مصدري واحد بشكل مستقل تماماً دون أي خلط مع غيره
 */
function chunkSingleText(rawText, maxWords) {
  const cleaned = cleanCardInput(rawText);
  if (!cleaned) return [];

  const allWords = cleaned.split(/\s+/).filter(Boolean);
  if (allWords.length === 1) {
    return [allWords[0]];
  }

  const sentences = splitIntoSentences(cleaned);
  const mergedSentences = mergeOneWordSentences(sentences);

  const chunks = [];
  for (const sentence of mergedSentences) {
    const sentenceChunks = chunkSentence(sentence, maxWords);
    for (const sc of sentenceChunks) {
      const cleanSc = sc.replace(/[،,;؛:—\-]+$/, '').trim();
      if (cleanSc) chunks.push(cleanSc);
    }
  }

  if (chunks.length > 1) {
    for (let i = 0; i < chunks.length; i++) {
      const wc = chunks[i].split(/\s+/).filter(Boolean).length;
      if (wc === 1) {
        if (i + 1 < chunks.length) {
          chunks[i + 1] = chunks[i] + ' ' + chunks[i + 1];
          chunks.splice(i, 1);
          i--;
        } else if (i > 0) {
          chunks[i - 1] = chunks[i - 1] + ' ' + chunks[i];
          chunks.splice(i, 1);
          i--;
        }
      }
    }
  }

  return chunks;
}

/**
 * تقسم قائمة النصوص (موضوع + حقائق) إلى بطاقات قصيرة متوازنة.
 * لا يتم دمج أو قطع أي نصوص عبر الحدود الفاصلة بين النصوص المصدرية.
 * @param {string[]} texts
 * @param {{ maxWords?: number, maxCards?: number }} [opts]
 * @returns {string[]}
 */
function splitIntoCardTexts(texts, { maxWords = DEFAULT_MAX_WORDS, maxCards = 8 } = {}) {
  if (!Array.isArray(texts)) return [];
  validateCardSources(texts);

  const validTexts = texts.filter(t => typeof t === 'string' && t.trim().length > 0);
  if (validTexts.length === 0) return [];

  function getChunksPerText(wordLimit) {
    return validTexts.map(t => chunkSingleText(t, wordLimit));
  }

  let limit = maxWords;
  let chunksPerText = getChunksPerText(limit);
  let totalCards = chunksPerText.reduce((sum, arr) => sum + arr.length, 0);

  // 1. رفع سقف الكلمات تدريجياً للنصوص إذا زاد العدد الإجمالي عن maxCards
  const limitSteps = [limit, Math.max(limit + 1, 10), Math.max(limit + 3, 12)];
  for (const nextLimit of limitSteps) {
    if (totalCards <= maxCards) break;
    if (nextLimit > limit) {
      limit = nextLimit;
      chunksPerText = getChunksPerText(limit);
      totalCards = chunksPerText.reduce((sum, arr) => sum + arr.length, 0);
    }
  }

  // 2. دمج أقصر شريحتين متجاورتين من نفس النص المصدري فقط
  while (totalCards > maxCards) {
    let bestTextIdx = -1;
    let bestChunkIdx = -1;
    let minCombinedLen = Infinity;

    for (let t = 0; t < chunksPerText.length; t++) {
      const list = chunksPerText[t];
      if (list.length >= 2) {
        for (let j = 0; j < list.length - 1; j++) {
          const combinedLen = list[j].length + list[j + 1].length;
          if (combinedLen < minCombinedLen) {
            minCombinedLen = combinedLen;
            bestTextIdx = t;
            bestChunkIdx = j;
          }
        }
      }
    }

    if (bestTextIdx !== -1 && bestChunkIdx !== -1) {
      const list = chunksPerText[bestTextIdx];
      list[bestChunkIdx] = `${list[bestChunkIdx]} ${list[bestChunkIdx + 1]}`;
      list.splice(bestChunkIdx + 1, 1);
      totalCards--;
    } else {
      break;
    }
  }

  // 3. إسقاط الشرائح الأخيرة من النصوص الأخيرة إذا استمر التجاوز (دون مساس بالخطاف)
  while (totalCards > maxCards) {
    let dropped = false;
    for (let t = chunksPerText.length - 1; t >= 0; t--) {
      const minChunksAllowed = (t === 0) ? 1 : 0;
      if (chunksPerText[t].length > minChunksAllowed) {
        chunksPerText[t].pop();
        totalCards--;
        dropped = true;
        break;
      }
    }
    if (!dropped) break;
  }

  const allChunks = chunksPerText.flat().filter(Boolean);

  // إزالة التكرارات المتطابقة فقط (بعد توحيد الفراغات والترقيم وحالة الأحرف)
  const seen = new Set();
  const dedupedChunks = [];
  for (const chunk of allChunks) {
    const norm = chunk.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!norm) continue;
    if (!seen.has(norm)) {
      seen.add(norm);
      dedupedChunks.push(chunk);
    }
  }

  return dedupedChunks.map(c => c.slice(0, MAX_CARD_CHARS).trim());
}

/**
 * @param {string[]} texts نص لكل بطاقة
 * @param {string} dir مجلد الإخراج
 * @param {string|object} [orientation=ORIENTATION] اتجاه البطاقة ('vertical'|'horizontal'|'square') — افتراضي من config.js
 * @returns {Promise<string[]>} مسارات البطاقات المولّدة
 */
async function makeCards(texts, dir, orientation = ORIENTATION) {
  fs.mkdirSync(dir, { recursive: true });
  const paths = [];
  for (let i = 0; i < texts.length; i++) {
    const p = path.join(dir, `card${i}.jpg`);
    await makeCard(texts[i], getCardColor(i), p, orientation);
    paths.push(p);
  }
  return paths;
}

/**
 * توليد بطاقات نصية متعددة ومقسمة من ترند (موضوع + حقائق).
 * @param {{ topic?: string, facts?: string[] }} trend
 * @param {string} dir
 * @param {string|object} [orientation=ORIENTATION]
 * @returns {Promise<string[]>}
 */
async function makeCardsFromTrend(trend, dir, orientation = ORIENTATION) {
  const topic = (trend && typeof trend.topic === 'string') ? trend.topic : '';
  const facts = Array.isArray(trend && trend.facts) ? trend.facts : [];
  validateCardSources(facts, 1);
  const cardTexts = splitIntoCardTexts([topic].concat(facts));
  return makeCards(cardTexts, dir, orientation);
}

/**
 * تحضير نصوص شرائح الكاروسيل من الترند (موضوع + حقائق) مع إضافة شريحة ختامية (CTA) في النهاية.
 * @param {{ topic?: string, facts?: string[], lang?: string }} trend
 * @param {{ maxSlides?: number }} [opts]
 * @returns {string[]}
 */
function buildCarouselTexts(trend, { maxSlides = 8 } = {}) {
  const safeMax = (typeof maxSlides === 'number' && maxSlides > 0) ? Math.floor(maxSlides) : 8;
  const topic = (trend && typeof trend.topic === 'string') ? trend.topic : '';
  const facts = Array.isArray(trend && trend.facts) ? trend.facts : [];
  validateCardSources(facts, 1);
  const cardTexts = splitIntoCardTexts([topic].concat(facts), { maxWords: 8, maxCards: safeMax });
  if (!cardTexts.length) return [];

  const lang = (trend && typeof trend.lang === 'string' && trend.lang.toLowerCase() === 'en') ? 'en' : 'ar';
  const ctaRaw = CAROUSEL_CTA_TEXTS[lang] || CAROUSEL_CTA_TEXTS.ar;
  const ctaText = sanitizeModelText(ctaRaw, MAX_CARD_CHARS);

  if (cardTexts.length < safeMax) {
    return cardTexts.concat([ctaText]);
  }
  const slides = cardTexts.slice(0, safeMax);
  slides[slides.length - 1] = ctaText;
  return slides;
}

/**
 * توليد صور كاروسيل إنستغرام بأبعاد 4:5 (1080x1350) من موضوع وحقائق الترند مع شريحة ختامية.
 * @param {{ topic?: string, facts?: string[], lang?: string }} trend
 * @param {string} dir مجلد الإخراج
 * @param {{ maxSlides?: number }} [opts]
 * @returns {Promise<string[]>} مسارات الصور المولّدة بترتيب العرض
 */
async function makeCarouselFromTrend(trend, dir, { maxSlides = 8 } = {}) {
  const slideTexts = buildCarouselTexts(trend, { maxSlides });
  if (!slideTexts.length) return [];
  fs.mkdirSync(dir, { recursive: true });
  const paths = [];
  for (let i = 0; i < slideTexts.length; i++) {
    const p = path.join(dir, `slide_${i}.jpg`);
    await makeCard(slideTexts[i], getCardColor(i), p, INSTAGRAM_CAROUSEL_ORIENTATION);
    paths.push(p);
  }
  return paths;
}

module.exports = {
  makeCard,
  makeCards,
  makeCardsFromTrend,
  makeCarouselFromTrend,
  buildCarouselTexts,
  getCardColor,
  INSTAGRAM_CAROUSEL_ORIENTATION,
  CAROUSEL_CTA_TEXTS,
  splitIntoCardTexts,
  escapeForFilter,
  safeColor,
  FONT_PATH,
  DEFAULT_COLORS,
  buildCardFilter,
  wrapText,
  computeHookWorstCaseBottom,
  computeCardGeometry,
  MAX_CARD_CHARS,
};

