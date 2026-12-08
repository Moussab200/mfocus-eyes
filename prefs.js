// تفضيلات واجهة بسيطة (الصوت المفضّل، آخر تصنيف مختار) — مو أسرار، فملف JSON عادي منفصل
// عن .env قصداً (نفس فلسفة فصل history.json عن .env بهالمشروع أصلاً).

const fs = require('fs');
const path = require('path');
const { baseDir } = require('./paths');

const testPrefsPath = process.env.NODE_ENV === 'test'
  ? process.env.VS_TEST_PREFS_PATH : undefined;
if (testPrefsPath && !path.isAbsolute(testPrefsPath)) {
  throw new Error('مسار تفضيلات الاختبار يجب أن يكون مطلقًا.');
}
const PREFS_PATH = testPrefsPath || path.join(baseDir(), 'prefs.json');
// brandLabel: توقيع نصي صغير ثابت بزاوية كل فيديو (اسم القناة/شعار قصير) — عامل تعرّف جمهور موثّق
// بالبحث الحي (نفس الأسلوب البصري بكل فيديو = تعرّف الجمهور، حتى بدون وجه). null = بدون توقيع.
// lang: لغة المحتوى ('ar' | 'en'). null = استخدم LANGUAGE من config.js. تغييرها بيغيّر
// التصنيفات والصوت وبنك الحقائق وسكربت Gemini سوا — نقطة تحكم وحدة.
// captionStyle: اسم قالب نمط الترجمة (من CAPTION_STYLES بـconfig.js). null = استخدم CAPTION_STYLE الافتراضي.
const DEFAULTS = {
  voice: null,
  niche: null,
  brandLabel: null,
  lang: null,
  captionStyle: null,
  useAntigravityFallback: true,
  agyFirst: true,
  drawAnim: true,
  animOverlay: true,
  drawnMode: false,
  autopilotEnabled: false,
  autopilotHour: 3,
  autopilotLastRunAt: null,
  autopilotLastResult: null,
  featProof: true,
  featPublishGate: true,
  featAudioVariation: true,
  featAudioPolish: true,
  featExperimentLog: true,
  featI18n16: true,
  featAutopilotV2: true,
  featFocusVariant: true,
  featWinningTitles: true,
  featTextThumb: true,
  featAutopilotCatchup: true,
  featLiveLowBandwidth: true,
}; // null = افتراضي config.js

function isAgyFallbackEnabled(prefs) {
  if (!prefs || typeof prefs !== 'object') return true;
  return prefs.useAntigravityFallback !== false;
}

function isAgyFirst(prefs) {
  if (!prefs || typeof prefs !== 'object') return true;
  return prefs.agyFirst !== false;
}

function loadPrefs() {
  if (!fs.existsSync(PREFS_PATH)) return { ...DEFAULTS };
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(PREFS_PATH, 'utf8')) };
  } catch {
    return { ...DEFAULTS }; // ملف تالف؟ منرجع للافتراضي بدل ما نوقف البرنامج
  }
}

function savePrefs(partial) {
  const merged = { ...loadPrefs(), ...partial };
  fs.writeFileSync(PREFS_PATH, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

module.exports = { loadPrefs, savePrefs, DEFAULTS, isAgyFallbackEnabled, isAgyFirst };
