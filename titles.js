// توليد بدائل عناوين وهاشتاغات محلية بدون Gemini وبدون شبكة (صفر تكلفة، صفر حصة يومية).
// الهدف: إعطاء المستخدم خيارات حقيقية متعددة ومصنفة لاختيار أفضل صياغة في شاشة المراجعة،
// بدل الاعتماد على التخمين الأول فقط. كل الدوال هنا صرفة وآمنة تماماً وخالية من أي طلبات خارجية.
// تأصيل صارم: ممنوع فبركة أي ادعاء ("سر"، "أغلب الناس") لا يدعمه النص الأصلي، والتحقق النحوي قبل الإخراج.

const { normalizeLang } = require('./config');
const { sanitizePublishText, sanitizeHashtag } = require('./sanitize');

const MAX_TITLE_LEN = 90;

const STYLES = {
  CURIOSITY_GAP: 'curiosity_gap',
  NUMBER_LED: 'number_led',
  CONTRADICTION: 'contradiction',
  DIRECT: 'direct',
  SUPERLATIVE: 'superlative',
};


/**
 * قص العنوان عند حد كلمة سليم دون قطع أي كلمة في المنتصف ودون ترك نقاط أو فواصل معلقة.
 * السقف الأقصى 90 محرفاً وهو الحد المعتمد بالمشروع لعرض منصات النشر (يوتيوب/تيك توك).
 */
function truncateAtWord(text, maxLen = MAX_TITLE_LEN) {
  if (!text || typeof text !== 'string') return '';
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxLen) return clean;

  const slice = clean.slice(0, maxLen);
  const lastSpace = clean[maxLen] === ' ' ? slice.length : slice.lastIndexOf(' ');
  if (lastSpace > 0) {
    return slice.slice(0, lastSpace).replace(/[,.:;!؟?،—\- ]+$/, '').trim();
  }
  return slice.trim();
}

const MAX_HOOK_CHARS = 32;

/**
 * فصل المصدر قبل التعقيم حتى لا يتحول سقف التعقيم إلى نهاية جملة مصطنعة.
 * نعقّم كل جملة مناسبة وحدها؛ والجملة الأطول من سقف العنوان تُرفض دون قص.
 */
function sourceSentences(text) {
  if (typeof text !== 'string') return [];
  const source = text.replace(/\s+/g, ' ').trim();
  if (!source) return [];

  const sentences = [];
  const boundary = /[.!?؟]+/g;
  let start = 0;
  let match;

  function addSentence(end) {
    const rawSentence = source.slice(start, end).trim();
    start = end;
    if (rawSentence.length > MAX_TITLE_LEN) return;

    const sentence = sanitizePublishText(rawSentence).replace(/\s+/g, ' ').trim();
    if (/[\p{L}\p{N}]/u.test(sentence)) sentences.push(sentence);
  }

  while ((match = boundary.exec(source)) !== null) {
    const end = match.index + match[0].length;
    if (end < source.length && source[end] !== ' ') continue;

    const following = source.slice(end + 1, end + 65);
    // الحرف الصغير أو الرقم أو الشرطة أو قيد المقارنة قد يكون تكملة للوصف.
    if (end < source.length && (
      !/[\p{Lu}\p{Lt}\p{Lo}]/u.test(following[0] || '') ||
      /^(?:in|within|among|only|not|except|but|compared)\b/i.test(following) ||
      /^(?:في|داخل|ضمن|بين|فقط|ليس|ليست|إلا|لكن|ولكن|مقارنة)(?:\s|$)/.test(following)
    )) {
      continue;
    }

    if (match[0].includes('.')) {
      // نقاط الحذف والاختصارات لا تسمح بحذف بقية النطاق أو الوصف.
      if (match[0] !== '.') continue;
      const preceding = source.slice(Math.max(start, match.index - 64), match.index);
      if (/\p{N}$/u.test(preceding) ||
          /\p{N}\s+\S+$/u.test(preceding) ||
          /(?:^|\s)\p{L}$/u.test(preceding) ||
          /(?:^|\s)(?:[a-z]{1,3}|approx|dept|misc|prof|corp|sept|(?:[a-z]\.)+[a-z])$/i.test(preceding)) {
        continue;
      }
    }

    addSentence(end);
  }

  if (start < source.length) addSentence(source.length);
  return sentences;
}

/**
 * اختيار جملة مصدر كاملة للغلاف، ثم تجربة الموضوع إن لم تناسب أي جملة من العنوان.
 * لا قص ولا حذف كلمات: بحد أقصى 32 محرفاً وست كلمات، وإلا نص فارغ.
 * @param {object|string} options أو كائن يحوي topic و title و lang
 * @returns {string}
 */
function makeThumbnailHook(options = {}) {
  const sources = typeof options === 'string'
    ? [options]
    : options && typeof options === 'object'
      ? [options.title, options.topic]
      : [];

  for (const source of sources) {
    for (const sentence of sourceSentences(source)) {
      if (sentence.length <= MAX_HOOK_CHARS && sentence.split(/\s+/).length <= 6) {
        return sentence;
      }
    }
  }

  return '';
}

const NUMBER_PATTERN = /(?<![\p{L}\p{N}_])[-+\u2212]?(?:\d+(?:[.,]\d+)?|[\u0660-\u0669]+)%?(?![\p{L}\p{N}_%])/u;

const AR_PREPS = new Set(['في', 'من', 'إلى', 'على', 'عن', 'مع', 'هو', 'هي', 'كان', 'أن', 'إن', 'قد', 'بـ', 'لـ']);
const EN_PREPS = new Set(['in', 'of', 'to', 'for', 'from', 'with', 'at', 'by', 'is', 'are', 'was', 'were', 'that', 'this']);

/**
 * استخراج الرقم والكلمات التابعة له من النص الأصلي حصراً لمنع أي فبركة أو اختراع أرقام.
 */
function extractNumberInfo(text, lang) {
  if (!text || typeof text !== 'string') return null;
  const match = text.match(NUMBER_PATTERN);
  if (!match) return null;

  const numStr = match[0];
  const preps = lang === 'en' ? EN_PREPS : AR_PREPS;
  const after = text.slice(match.index + numStr.length).trim();
  const wordsAfter = after.split(/\s+/).slice(0, 2);

  const cleanWords = [];
  for (const raw of wordsAfter) {
    const w = raw.replace(/(?<![,.:;!؟?،—\-()])[,.:;!؟?،—\-()]+$/, '');
    if (!w || preps.has(w.toLowerCase())) break;
    cleanWords.push(w);
  }

  let figure = numStr;
  if (cleanWords.length > 0) {
    figure = `${numStr} ${cleanWords.join(' ')}`;
  }
  return { numStr, figure };
}

const AR_SUPERLATIVES = [
  'أكبر', 'أصغر', 'أسرع', 'أبطأ', 'أطول', 'أقصر', 'أعلى', 'أدنى', 'أعمق',
  'أقدم', 'أحدث', 'أول', 'أولى', 'آخر', 'أكثر', 'أكتر', 'أقل', 'أقوى',
  'أضعف', 'أسخن', 'أحر', 'أبرد', 'أفضل', 'أحسن', 'أسوأ', 'أعظم', 'أندر',
  'أهم', 'أخطر', 'أسهل', 'أصعب', 'أثقل', 'أتقل', 'أخف', 'الوحيد', 'الوحيدة',
  'على الإطلاق', 'في التاريخ', 'بالتاريخ', 'في العالم', 'بالعالم',
  'في الكون', 'بالكون', 'في النظام الشمسي', 'بالنظام الشمسي', 'على وجه الأرض'
];

const EN_SUPERLATIVES = [
  'largest', 'biggest', 'fastest', 'slowest', 'longest', 'tallest', 'shortest',
  'highest', 'lowest', 'deepest', 'oldest', 'newest', 'latest', 'earliest',
  'strongest', 'weakest', 'hottest', 'coldest', 'greatest', 'rarest',
  'heaviest', 'lightest', 'hardest', 'easiest', 'first', 'most', 'least',
  'best', 'worst', 'the only', 'only', 'in history', 'ever', 'of all time',
  'on earth', 'in the world', 'in the universe', 'in the solar system'
];

/**
 * فحص النص إن كان يدعم صيغة تفضيل أو مقياس أقصى حقيقي دون فبركة أو اختراع مبالغات.
 */
function findSuperlative(text, lang) {
  if (!text || typeof text !== 'string') return null;
  const list = lang === 'en' ? EN_SUPERLATIVES : AR_SUPERLATIVES;
  const lower = text.toLowerCase();
  for (const s of list) {
    const reg = new RegExp(`(?:^|\\s|[.,!؟?،])${s}(?:\\s|[.,!؟?،]|$)`, 'i');
    if (reg.test(lower)) {
      return s;
    }
  }
  return null;
}

const AR_SPLIT_VERBS = [
  'فيه', 'فيها', 'عنده', 'عندها', 'له', 'لها', 'هو', 'هي', 'كان', 'كانت',
  'يعد', 'تعد', 'يعتبر', 'تعتبر', 'يصل', 'تصل', 'يقدر', 'تقدر', 'يمكن',
  'تم', 'بدأ', 'بدأت', 'ظهر', 'ظهرت', 'وجد', 'وجدت', 'سمي', 'سميت',
  'سُمي', 'سُميت', 'اتبعتت', 'اتولدت', 'اتولّدت', 'ما', 'لا', 'ليس', 'ليست',
  'بيـ', 'بتـ', 'بياخد', 'بتاخد', 'بيرفع', 'بترفع', 'بيعمل', 'بتعمل',
  'بينام', 'بتنام', 'بيكبر', 'بتكبر', 'بيوصل', 'بتوصل', 'بيساعد', 'بتساعد',
  'بيقلل', 'بتقلل', 'بيفرز', 'بتفرز', 'بيأثر', 'بتأثر', 'بيتكون', 'بتتكون',
  'بيطفو', 'بتطفو', 'بيتذوق', 'بتتذوق', 'تزن', 'يزن', 'بلغ', 'بلغت'
];

const EN_SPLIT_VERBS = [
  'is', 'are', 'was', 'were', 'has', 'have', 'had', 'can', 'could', 'will',
  'would', 'does', 'do', 'did', "doesn't", "don't", 'cannot', "won't",
  'drifts', 'sleeps', 'sleep', 'grows', 'grow', 'makes', 'make', 'weighed',
  'weighs', 'held', 'holds', 'created', 'invented', 'runs', 'run', 'travels',
  'travel', 'began', 'begins', 'tastes', 'taste', 'floats', 'float',
  'spreading', 'hitting', 'hits', 'carried', 'carries', 'carry', 'found',
  'find', 'finds', 'never', 'spoils', 'spoil', 'lasts', 'last', 'contains',
  'contain', 'eats', 'eat', 'lives', 'live', 'dies', 'die', 'produces',
  'produce', 'uses', 'use', 'requires', 'require', 'costs', 'cost'
];

/**
 * التحقق من صلاحية الفاعل المستخرج: لا يحتوي علامات ترقيم جمل ولا ينتهي بأدوات معلقة.
 */
function isValidSubject(subj, lang) {
  if (!subj || typeof subj !== 'string') return false;
  const clean = subj.trim();
  if (clean.length < 2 || clean.length > 45) return false;

  // لا يجوز أن يحتوي على علامات ترقيم ناهية للجمل
  if (/[.!?؟؛;\n]/.test(clean)) return false;

  const words = clean.split(/\s+/);
  const firstWord = words[0].toLowerCase();
  const lastWord = words[words.length - 1].toLowerCase();

  const invalidArEnds = new Set(['في', 'من', 'إلى', 'على', 'عن', 'مع', 'أن', 'إن', 'و', 'أو', 'ثم', 'لكن', 'لأن', 'كـ', 'بـ', 'لـ', 'كل', 'غير', 'بعد', 'قبل', 'حول', 'بين']);
  const invalidEnEnds = new Set(['in', 'of', 'to', 'for', 'with', 'at', 'by', 'from', 'about', 'the', 'a', 'an', 'and', 'or', 'but', 'that', 'this', 'is', 'are', 'was', 'were', 'not']);

  const badEnds = lang === 'en' ? invalidEnEnds : invalidArEnds;
  // **حرف جر** بالبداية بيبطّل الفاعل مهما كان طوله ("في الصباح الباكر" شبه جملة مو فاعل،
  // والنتيجة عنوان بتركيب معلّق). بس **مقالة التعريف** (the/a/an/ال) بداية طبيعية لفاعل سليم
  // ("The cheetah runs...") — فهي ممنوعة بالنهاية بس، مو بالبداية.
  const okAsFirst = lang === 'en'
    ? new Set(['the', 'a', 'an'])
    : new Set();
  if (badEnds.has(firstWord) && !okAsFirst.has(firstWord)) return false;
  if (badEnds.has(lastWord)) return false;

  return true;
}

/**
 * استخراج الفاعل أو المبتدأ الرئيسي من نص الحقيقة لاستخدامه كمركز للقوالب.
 * يتوقف تماماً عند حدود الجمل وعلامات الترقيم ولا يدمج فترات جملية أبداً.
 */
function extractSubject(text, lang) {
  if (!text || typeof text !== 'string') return '';
  const clean = text.trim().replace(/[^\S\n]+/g, ' ');
  if (!clean) return '';

  // التوقف الصارم عند أول حد جملة ناهٍ — مستحيل يقطع عبر نقطة أو فاصلة منقوطة
  const firstSentence = clean.split(/[.!?؟؛;\n]+/)[0].trim();
  if (!firstSentence) return '';

  // التوقف عند أول فاصل عبارة داخل الجملة الأولى
  const firstClause = firstSentence.split(/[,،—–\-]+/)[0].trim();
  const target = firstClause.length >= 3 ? firstClause : firstSentence;

  const verbs = lang === 'en' ? EN_SPLIT_VERBS : AR_SPLIT_VERBS;
  const words = target.split(/\s+/);

  for (let i = 1; i < Math.min(words.length, 6); i++) {
    const w = words[i].toLowerCase().replace(/[,،:.]/g, '');
    if (verbs.includes(w) || (lang === 'ar' && (w.startsWith('بي') || w.startsWith('بت')))) {
      const subj = words.slice(0, i).join(' ').replace(/[,،:.—\-]+$/, '').trim();
      if (isValidSubject(subj, lang)) return subj;
    }
  }

  const fallbackWords = words.slice(0, Math.min(words.length, 3)).join(' ').replace(/[,،:.—\-]+$/, '').trim();
  if (isValidSubject(fallbackWords, lang)) {
    return fallbackWords;
  }

  return '';
}

/**
 * فحص سلامة المرشح: يجب أن يطابق جملة مصدر كاملة دون تركيب أو حذف قيود.
 */
function isCandidateValid(text, rawSource = '', lang = 'ar') {
  if (!text || typeof text !== 'string') return false;
  const clean = text.trim();
  const shortQuestion = /[\p{L}\p{N}]\p{M}*[?؟]+$/u.test(clean);
  if ((clean.length < 5 && !shortQuestion) || clean.length > MAX_TITLE_LEN) return false;

  // المطابقة الكاملة تمنع تركيب الجمل، مع إبقاء الاختصارات والفاصلة المنقوطة الأصلية.
  if (!sourceSentences(rawSource).includes(clean)) {
    return false;
  }

  // فحص عدم فبركة الأسرار إن لم تكن مذكورة صراحة بالأصل
  const sourceHasSecret = /(?:^|\s)(?:سر|أسرار|secret|secrets)(?:$|\s|[.,!؟?])/i.test(rawSource);
  if (!sourceHasSecret) {
    if (/(?:^|\s)(?:سر|السر|أسرار|الأسرار|secret|secrets)(?:$|\s|[.,!؟?])/i.test(clean)) {
      return false;
    }
  }

  // فحص عدم فبركة ادعاءات حول "أغلب الناس" أو ما يعتقده الجميع إن لم ترد بالأصل
  const sourceHasBelief = /(?:أغلب الناس|معظم الناس|الجميع|most people|everyone|popular belief)/i.test(rawSource);
  if (!sourceHasBelief) {
    if (/(?:أغلب الناس|معظم الناس|الجميع|يعرفه الناس|most people|everyone gets wrong|what most people believe)/i.test(clean)) {
      return false;
    }
  }

  // فحص عدم ترك حروف جر أو أدوات عطف معلقة بنهاية العنوان
  const trailingPrepAr = /(?:^|\s)(?:في|من|إلى|على|عن|مع|أن|إن|و|أو|ثم|حول|بـ|لـ)$/;
  const trailingPrepEn = /\b(?:in|of|to|for|with|at|by|from|about|the|a|an|and|or)$/i;
  if (trailingPrepAr.test(clean) || trailingPrepEn.test(clean)) {
    return false;
  }

  return true;
}


/** يضيف "ال" (بلا تطويل: «الأعظم» مش «الـأعظم») فقط لصفة تفضيل بسيطة كلمة وحدة وما بتبلش بألف-لام أصلاً — غير هيك (عبارة متعددة
 * الكلمات متل "في العالم"، أو كلمة معرّفة أصلاً متل "الوحيد") بيرجعها كما هي بلا بادئة، لأنه إضافة
 * "الـ" فوق هاي الحالات بتنتج نص مكسور نحوياً ("الـالوحيد"، "الـفي العالم").
 */
function withDefiniteArticle(sup) {
  if (!sup || sup.includes(' ') || sup.startsWith('ال')) return sup;
  return `ال${sup}`;
}


/**
 * يولّد عدة صيغ عناوين مؤصلة وموثوقة لعرضها على المستخدم في شاشة المراجعة.
 * @param {object} params
 * @param {string} params.topic نص الموضوع أو الحقيقة الأساسية
 * @param {string} [params.narration] نص التعليق الصوتي إن وُجد
 * @param {'ar'|'en'} [params.lang] لغة العنوان (افتراضي عبر normalizeLang)
 * @param {number} [params.count] الحد الأقصى للبدائل المطلوبة (افتراضي 5)
 * @param {function} [params.rng] دالة عشوائية قابلة للحقن للاختبار الحتمي
 * @returns {{ style: string, text: string }[]}
 */
function makeTitleVariants({ topic, narration = '', lang, count = 5, rng = Math.random } = {}) {
  if (!topic || typeof topic !== 'string' || !topic.trim()) {
    return [];
  }
  if (narration != null && typeof narration !== 'string') return [];

  const activeLang = normalizeLang(lang || (/[\u0600-\u06FF]/.test(topic) ? 'ar' : 'en'));
  const source = typeof narration === 'string' && narration.trim() ? narration : topic;
  const maxCount = typeof count === 'number' && count > 0 ? count : 5;
  const candidates = [];
  const seenTexts = new Set();

  // التعليق، إن وجد، هو المصدر الوحيد. يُفصل المصدر كاملاً قبل تعقيم الجمل المناسبة.
  for (const text of sourceSentences(source)) {
    if (seenTexts.has(text)) continue;
    // الجملة مستخرجة كاملة بالفعل؛ لا نعيد تحليل المصدر كله لكل مرشح.
    if (!isCandidateValid(text, text, activeLang)) continue;
    seenTexts.add(text);
    candidates.push({ style: STYLES.DIRECT, text });
    if (candidates.length >= maxCount) break;
  }

  return candidates.slice(0, maxCount);
}

// ═══ الهاشتاغات المقترحة ═══
const AR_BASE_HASHTAGS = ['معلومة', 'هل_تعلم', 'حقائق', 'محتوى_مفيد', 'ثقافة', 'اكتشف'];
const EN_BASE_HASHTAGS = ['facts', 'didyouknow', 'curiosity', 'learn', 'knowledge', 'mindblowing'];

const AR_STOP_WORDS = new Set([
  'في', 'من', 'على', 'إلى', 'عن', 'مع', 'هذا', 'هذه', 'تم', 'كان', 'كانت',
  'هو', 'هي', 'أن', 'إن', 'التي', 'الذي', 'الذين', 'كل', 'أو', 'ثم', 'حيث',
  'ما', 'لا', 'لم', 'لن', 'قد', 'بين', 'حول', 'غير', 'بعد', 'قبل', 'حوالي',
  'بس', 'يلي', 'شو', 'مو', 'عم', 'رح', 'بدون', 'أكتر', 'أقل'
]);

const EN_STOP_WORDS = new Set([
  'the', 'is', 'are', 'was', 'were', 'has', 'have', 'had', 'and', 'or', 'in',
  'on', 'at', 'to', 'for', 'of', 'with', 'by', 'an', 'a', 'this', 'that',
  'these', 'those', 'it', 'its', 'from', 'about', 'just', 'more', 'less',
  'over', 'under', 'into', 'than', 'not', 'can', 'will', 'would', 'could'
]);

/**
 * اشتقاق هاشتاغات نظيفة ومتوافقة مع منصات النشر من كلمات الموضوع والقائمة الجاهزة.
 * @param {object} params
 * @param {string} [params.topic] نص الموضوع
 * @param {string} [params.narration] التعليق الصوتي
 * @param {'ar'|'en'} [params.lang] لغة الوسوم
 * @param {string} [params.niche] تصنيف الفيديو
 * @returns {string[]}
 */
function suggestHashtags({ topic = '', narration = '', lang, niche = '' } = {}) {
  const cleanTopic = sanitizePublishText(topic || '');
  const activeLang = normalizeLang(lang || (/[\u0600-\u06FF]/.test(cleanTopic) ? 'ar' : 'en'));
  const isEn = activeLang === 'en';

  const stopWords = isEn ? EN_STOP_WORDS : AR_STOP_WORDS;
  const pool = isEn ? [...EN_BASE_HASHTAGS] : [...AR_BASE_HASHTAGS];

  const rawTags = [];

  const words = cleanTopic
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map(w => w.trim())
    .filter(w => w.length >= 3 && !stopWords.has(w.toLowerCase()));

  for (const w of words.slice(0, 4)) {
    rawTags.push(w);
  }

  if (niche && typeof niche === 'string') {
    const nicheClean = niche
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(w => w.length
 >= 3 && !stopWords.has(w.toLowerCase()));
    for (const w of nicheClean.slice(0, 2)) {
      rawTags.push(w);
    }
  }

  for (const tag of pool) {
    rawTags.push(tag);
  }

  const result = [];
  const seen = new Set();

  for (const raw of rawTags) {
    const sanitized = sanitizeHashtag(raw);
    if (!sanitized || seen.has(sanitized)) continue;
    seen.add(sanitized);
    result.push(sanitized);
  }

  return result.slice(0, 7);
}

module.exports = {
  withDefiniteArticle,
  makeTitleVariants,
  suggestHashtags,
  truncateAtWord,
  makeThumbnailHook,
  extractSubject,
  extractNumberInfo,
  findSuperlative,
  isValidSubject,
  isCandidateValid,
  STYLES,
};