// محرك توليد ومزج أصوات الأمبيانت الاصطناعية وتكامل الملفات الصوتية
// دوال صرفة، بدون Electron، تعتمد على فلاتر ffmpeg المصدرية لتوليد الصوت لحظياً بدقة وبدون ملفات خارجية

const fs = require('fs');
const { execFile } = require('child_process');
const { AMBIENT_TARGET_LUFS, AMBIENT_DEFAULT_FILE_LUFS } = require('./config');

const SAMPLE_RATE = 48000;
// ثوابت عمق تموج الأمواج والرياح لتقليل مدى الجهارة (LRA <= 6 LU) — سيُعاد قياسها وضبطها من المنسق
const WAVES_SWELL_DEPTH_1 = 0.42; // سابقاً 0.85
const WAVES_SWELL_DEPTH_2 = 0.40; // سابقاً 0.80
const WIND_SWELL_DEPTH_1 = 0.35;  // سابقاً 0.70
const WIND_SWELL_DEPTH_2 = 0.38;  // سابقاً 0.75

const swell = (period, depth) => `volume='${(1 - depth).toFixed(2)}+${depth}*(0.5+0.5*sin(2*PI*t/${period}))':eval=frame`;
const noise = (D, color, seed, a = 0.5) => `anoisesrc=d=${D}:c=${color}:r=${SAMPLE_RATE}:a=${a}:seed=${seed}`;
// decaying-noise bursts = crackle / droplets; rate = probability per sample, decay = per-sample envelope decay
const burst = (D, rate, decay, seed) => {
  const SEED = (Math.abs(Math.floor(Number(seed) || 0)) % 2147483647) * 7919 + 1;
  return `aevalsrc=exprs='if(eq(n\\,0)\\,st(1\\,${SEED})\\,0)\\;st(0\\,if(lt(random(1)\\,${rate})\\,1\\,ld(0)*${decay}))\\;(random(1)-0.5)*2*ld(0)*ld(0)':s=${SAMPLE_RATE}:d=${D}`;
};

const INTENSITIES = ['light', 'medium', 'heavy'];

const SMART_SLEEP_MIN_SECONDS = 5400;

/**
 * فلتر النوم الذكي: صوت كامل أول 45 دقيقة ثم انخفاض تدريجي 10 ديسيبل على 30 دقيقة.
 * دالة صرفة ترجع نص فلتر ffmpeg.
 * @param {object} [opts]
 * @param {number} [opts.fullSeconds=2700]
 * @param {number} [opts.fadeSeconds=1800]
 * @param {number} [opts.dropDb=10]
 * @returns {string}
 */
function smartSleepFilter({ fullSeconds = 2700, fadeSeconds = 1800, dropDb = 10 } = {}) {
  const full = Number(fullSeconds);
  const fade = Number(fadeSeconds);
  const drop = Number(dropDb);
  const fadeEnd = full + fade;
  return `volume='if(lt(t,${full}),1,if(lt(t,${fadeEnd}),pow(10,-${drop}*(t-${full})/${fade}/20),pow(10,-${drop}/20)))':eval=frame`;
}

function resolveSmartSleepFilter(value) {
  if (typeof value !== 'string') {
    return smartSleepFilter(typeof value === 'object' ? value : {});
  }

  // نقبل النص فقط إذا طابق فلتر النوم المبني من أرقام.
  const match = value.length <= 512
    ? /^volume='if\(lt\(t,([^,]+)\),1,if\(lt\(t,[^,]+\),pow\(10,-([^*]+)\*\(t-[^)]+\)\/([^/]+)\/20\),/.exec(value)
    : null;
  if (match) {
    const filter = smartSleepFilter({
      fullSeconds: Number(match[1]),
      fadeSeconds: Number(match[3]),
      dropDb: Number(match[2]),
    });
    if (filter === value) return filter;
  }

  throw new Error('مرشح النوم الذكي غير صالح.');
}

/**
 * يختار مستوى الشدة بشكل قطعي بناءً على قيمة البذرة.
 * @param {number|string} seed
 * @returns {'light'|'medium'|'heavy'}
 */
function pickIntensity(seed) {
  return INTENSITIES[Math.abs(Math.floor(Number(seed) || 0)) % 3];
}

/**
 * يرجع تسمية مستوى الشدة حسب اللغة المطلوبة.
 * @param {string} intensity
 * @param {string} lang
 * @returns {string}
 */
function intensityLabel(intensity, lang) {
  const isEn = lang === 'en';
  switch (intensity) {
    case 'light':
      return isEn ? 'Light' : 'خفيف';
    case 'medium':
      return isEn ? 'Gentle' : 'متوسط';
    case 'heavy':
      return isEn ? 'Heavy' : 'غزير';
    default:
      return '';
  }
}

const burstVol = (base, k = 1) => (k === 1 ? `${base}` : `${Number((base * k).toFixed(4))}`);

const RECIPES = {
  fire_home: (D, s = 0, k = 1) => [
    `${noise(D, 'brown', 1 + s)},lowpass=f=260,volume=0.7`,
    `${burst(D, 0.0005, 0.9987, 3 + s)},highpass=f=900,lowpass=f=7000,volume=${burstVol(0.9, k)}`,
  ],
  fire_camp: (D, s = 0, k = 1) => [
    `${noise(D, 'brown', 5 + s)},lowpass=f=300,volume=0.7`,
    `${burst(D, 0.0009, 0.9985, 7 + s)},highpass=f=800,lowpass=f=7500,volume=${burstVol(0.9, k)}`,
    `${noise(D, 'pink', 9 + s)},highpass=f=300,lowpass=f=900,${swell(7.5, 0.7)},volume=0.25`,
  ],
  rain_window: (D, s = 0, k = 1) => [
    `${noise(D, 'pink', 11 + s)},highpass=f=500,lowpass=f=9000,${swell(14, 0.15)},volume=0.9`,
    `${burst(D, 0.006, 0.985, 13 + s)},highpass=f=1800,lowpass=f=8000,volume=${burstVol(0.9, k)}`,
    `${noise(D, 'brown', 15 + s)},lowpass=f=180,volume=0.5`,
  ],
  rain_forest: (D, s = 0, k = 1) => [
    `${noise(D, 'pink', 21 + s)},highpass=f=600,lowpass=f=7000,${swell(17, 0.15)},volume=0.8`,
    `${burst(D, 0.004, 0.988, 23 + s)},highpass=f=1500,lowpass=f=7000,volume=${burstVol(0.8, k)}`,
    `${noise(D, 'pink', 25 + s)},highpass=f=1000,lowpass=f=3500,${swell(10, 0.6)},volume=0.3`,
  ],
  waves: (D, s = 0) => [
    `${noise(D, 'brown', 31 + s)},lowpass=f=900,${swell(11, WAVES_SWELL_DEPTH_1)},volume=2.2`,
    `${noise(D, 'pink', 33 + s)},highpass=f=1500,lowpass=f=6000,${swell(12.6, WAVES_SWELL_DEPTH_2)},volume=0.7`,
  ],
  stream: (D, s = 0) => [
    `${noise(D, 'pink', 41 + s)},highpass=f=400,lowpass=f=7000,tremolo=f=7:d=0.25,volume=0.9`,
    `${noise(D, 'brown', 43 + s)},lowpass=f=500,${swell(3.3, 0.3)},volume=1.4`,
  ],
  wind: (D, s = 0) => [
    `${noise(D, 'brown', 51 + s)},lowpass=f=600,highpass=f=80,${swell(8.3, WIND_SWELL_DEPTH_1)},volume=2.4`,
    `${noise(D, 'pink', 53 + s)},highpass=f=1000,lowpass=f=3000,${swell(12.7, WIND_SWELL_DEPTH_2)},volume=0.35`,
  ],
  candle_room: (D, s = 0) => [
    `${noise(D, 'brown', 61 + s)},lowpass=f=140,volume=0.7`,
    `${burst(D, 0.00012, 0.9985, 63 + s)},highpass=f=1200,lowpass=f=6000,volume=0.8`,
  ],
  white_noise: (D, s = 0) => [
    `${noise(D, 'white', 71 + s)},lowpass=f=12000,volume=0.35`,
  ],
  pink_noise: (D, s = 0) => [
    `${noise(D, 'pink', 73 + s)},volume=0.8`,
  ],
  brown_noise: (D, s = 0) => [
    `${noise(D, 'brown', 75 + s)},lowpass=f=900,volume=1.6`,
  ],
  deep_brown: (D, s = 0) => [
    `${noise(D, 'brown', 181 + s)},lowpass=f=420,equalizer=f=180:t=q:w=1:g=4,volume=1.6`,
  ],
  heartbeat: (D, s = 0) => [
    `aevalsrc=exprs='sin(2*PI*50*t)*(exp(-18*mod(t\\,1))+0.6*exp(-22*mod(t-0.28\\,1))*gte(mod(t\\,1)\\,0.28))':s=${SAMPLE_RATE}:d=${D},lowpass=f=120,volume=0.4`,
  ],
  green_noise: (D, s = 0) => [
    `${noise(D, 'pink', 91 + s)},bandpass=f=500:width_type=o:w=2.5,volume=2.0`,
  ],
  fan: (D, s = 0) => [
    `${noise(D, 'brown', 93 + s)},lowpass=f=1200,highpass=f=60,tremolo=f=7:d=0.06,volume=1.6`,
    `${noise(D, 'pink', 95 + s)},bandpass=f=900:width_type=o:w=1.5,volume=0.35`,
  ],
  ac: (D, s = 0) => [
    `${noise(D, 'brown', 191 + s)},lowpass=f=1500,highpass=f=80,volume=1.4`,
    `${noise(D, 'pink', 193 + s)},bandpass=f=2500:width_type=o:w=1.2,volume=0.25`,
    `sine=frequency=120:sample_rate=${SAMPLE_RATE}:duration=${D},volume=0.02`,
  ],
  heater: (D, s = 0) => [
    `${noise(D, 'brown', 195 + s)},lowpass=f=800,highpass=f=50,tremolo=f=11:d=0.05,volume=1.7`,
    `${noise(D, 'pink', 197 + s)},bandpass=f=600:width_type=o:w=1.5,volume=0.3`,
  ],
  airplane: (D, s = 0) => [
    `${noise(D, 'brown', 97 + s)},lowpass=f=450,volume=2.2`,
    `${noise(D, 'pink', 99 + s)},bandpass=f=300:width_type=o:w=2,volume=0.5`,
  ],
  thunder: (D, s = 0) => [
    `${burst(D, 0.0000005, 0.999985, 101 + s)},lowpass=f=160,lowpass=f=160,volume=9`,
    `${noise(D, 'brown', 103 + s)},lowpass=f=90,volume=0.15`,
  ],
  womb: (D, s = 0) => [
    `${noise(D, 'brown', 105 + s)},lowpass=f=350,${swell(1.1, 0.35)},volume=1.8`,
  ],
  heavy_rain: (D, s = 0, k = 1) => [
    `${noise(D, 'pink', 111 + s)},highpass=f=400,lowpass=f=8000,${swell(10, 0.12)},volume=1.0`,
    `${burst(D, 0.012, 0.982, 113 + s)},highpass=f=1200,lowpass=f=7500,volume=${burstVol(1.1, k)}`,
    `${noise(D, 'brown', 115 + s)},lowpass=f=240,volume=0.8`,
  ],
  rain_car: (D, s = 0, k = 1) => [
    `${noise(D, 'pink', 121 + s)},highpass=f=350,lowpass=f=4500,${swell(12, 0.1)},volume=0.85`,
    `${burst(D, 0.008, 0.983, 123 + s)},highpass=f=900,lowpass=f=6000,volume=${burstVol(0.85, k)}`,
    `${noise(D, 'brown', 125 + s)},lowpass=f=200,volume=0.7`,
  ],
  waterfall: (D, s = 0) => [
    `${noise(D, 'brown', 131 + s)},lowpass=f=400,volume=1.8`,
    `${noise(D, 'pink', 133 + s)},highpass=f=300,lowpass=f=5500,${swell(15, 0.15)},volume=0.9`,
    `${noise(D, 'white', 135 + s)},highpass=f=2000,lowpass=f=8000,volume=0.2`,
  ],
  river: (D, s = 0) => [
    `${noise(D, 'pink', 141 + s)},highpass=f=300,lowpass=f=6000,tremolo=f=5:d=0.2,volume=0.9`,
    `${noise(D, 'brown', 143 + s)},lowpass=f=600,${swell(4.5, 0.25)},volume=1.3`,
  ],
  blizzard: (D, s = 0) => [
    `${noise(D, 'brown', 151 + s)},lowpass=f=500,highpass=f=70,${swell(6.2, 0.45)},volume=2.2`,
    `${noise(D, 'pink', 153 + s)},highpass=f=700,lowpass=f=3500,${swell(9.1, 0.4)},volume=0.45`,
  ],
  night_crickets: (D, s = 0) => [
    `${noise(D, 'white', 161 + s)},bandpass=f=4500:width_type=o:w=0.5,tremolo=f=14:d=0.85,volume=0.8`,
    `${noise(D, 'pink', 163 + s)},bandpass=f=4200:width_type=o:w=0.8,tremolo=f=3:d=0.5,volume=0.3`,
    `${noise(D, 'brown', 165 + s)},lowpass=f=160,volume=0.3`,
  ],
  washing_machine: (D, s = 0) => [
    `${noise(D, 'brown', 171 + s)},lowpass=f=350,highpass=f=50,tremolo=f=1.8:d=0.25,volume=1.8`,
    `${noise(D, 'pink', 173 + s)},bandpass=f=600:width_type=o:w=2,tremolo=f=1.8:d=0.3,volume=0.4`,
  ],
  dryer: (D, s = 0) => [
    `${noise(D, 'brown', 181 + s)},lowpass=f=280,highpass=f=40,tremolo=f=1.2:d=0.2,volume=1.9`,
    `${noise(D, 'pink', 183 + s)},bandpass=f=400:width_type=o:w=2.2,volume=0.35`,
  ],
  shower: (D, s = 0, k = 1) => [
    `${noise(D, 'pink', 191 + s)},highpass=f=600,lowpass=f=8000,volume=0.85`,
    `${burst(D, 0.009, 0.983, 193 + s)},highpass=f=1500,lowpass=f=7000,volume=${burstVol(0.85, k)}`,
    `${noise(D, 'brown', 195 + s)},lowpass=f=250,volume=0.6`,
  ],
};

const SOUND_CATALOG = [
  { id: 'fire_home', label: 'نار مدفأة', labelEn: 'Fireplace crackle' },
  { id: 'fire_camp', label: 'نار مخيم', labelEn: 'Campfire' },
  { id: 'rain_window', label: 'مطر على نافذة', labelEn: 'Rain on window' },
  { id: 'rain_forest', label: 'مطر بالغابة', labelEn: 'Rain in the forest' },
  { id: 'waves', label: 'أمواج البحر', labelEn: 'Ocean waves' },
  { id: 'stream', label: 'جدول ماء', labelEn: 'Flowing stream' },
  { id: 'wind', label: 'رياح هادئة', labelEn: 'Soft wind' },
  { id: 'candle_room', label: 'هدوء غرفة وشمعة', labelEn: 'Quiet room' },
  { id: 'white_noise', label: 'ضوضاء بيضاء', labelEn: 'White noise' },
  { id: 'pink_noise', label: 'ضوضاء وردية', labelEn: 'Pink noise' },
  { id: 'brown_noise', label: 'ضوضاء بنية', labelEn: 'Brown noise' },
  { id: 'deep_brown', label: 'ضوضاء بنية ثقيلة', labelEn: 'Weighted brown noise' },
  { id: 'heartbeat', label: 'نبض قلب هادئ', labelEn: 'Soft heartbeat' },
  { id: 'green_noise', label: 'ضوضاء خضراء', labelEn: 'Green noise' },
  { id: 'fan', label: 'صوت مروحة', labelEn: 'Fan noise' },
  { id: 'ac', label: 'صوت مكيّف', labelEn: 'Air conditioner' },
  { id: 'heater', label: 'دفاية بمروحة', labelEn: 'Heater fan' },
  { id: 'airplane', label: 'هدير طائرة', labelEn: 'Airplane cabin' },
  { id: 'thunder', label: 'رعد بعيد', labelEn: 'Distant thunder' },
  { id: 'womb', label: 'أصوات رحم الأم', labelEn: 'Womb sounds' },
  { id: 'heavy_rain', label: 'مطر غزير على سقف', labelEn: 'Heavy rain on roof' },
  { id: 'rain_car', label: 'مطر على سيارة', labelEn: 'Rain on car' },
  { id: 'waterfall', label: 'شلال مياه', labelEn: 'Waterfall' },
  { id: 'river', label: 'صوت النهر', labelEn: 'River stream' },
  { id: 'blizzard', label: 'عاصفة ثلجية', labelEn: 'Blizzard wind' },
  { id: 'night_crickets', label: 'صراصير الليل', labelEn: 'Night crickets' },
  { id: 'washing_machine', label: 'غسالة ملابس', labelEn: 'Washing machine' },
  { id: 'dryer', label: 'مجفف ملابس', labelEn: 'Clothes dryer' },
  { id: 'shower', label: 'دش استحمام', labelEn: 'Running shower' },
];

// قيم الجهارة المتكاملة (LUFS) المقاسة عبر ebur128 لكل وصفة منفردة بحجم 1 — يجب إعادة قياسها عند تعديل أي وصفة
const RECIPE_LUFS = {
  fire_home: -17.5,
  fire_camp: -15.5,
  rain_window: -16.7,
  rain_forest: -19.0,
  waves: -16.7,
  stream: -19.5,
  wind: -17.2,
  candle_room: -25.0,
  white_noise: -20.0, // مقاس حياً 2026-09-24
  pink_noise: -22.6,  // مقاس حياً 2026-09-24
  brown_noise: -18.6, // مقاس حياً 2026-09-24
  deep_brown: -17.3, // مقاس حياً 2026-10-04
  heartbeat: -29.0,   // مقاس حياً 2026-09-24
  green_noise: -21.2, // مقاس حياً 2026-09-26
  fan: -19.1,         // مقاس حياً 2026-09-26
  ac: -20.1, // مقاس حياً 2026-10-04
  heater: -18.7, // مقاس حياً 2026-10-04
  airplane: -16.7,    // مقاس حياً 2026-09-26
  thunder: -22.9,     // مقاس حياً 2026-09-26
  womb: -20.5,        // مقاس حياً 2026-09-26
  heavy_rain: -17.0,
  rain_car: -18.0,
  waterfall: -16.5,
  river: -18.5,
  blizzard: -17.5,
  night_crickets: -22.0,
  washing_machine: -18.5,
  dryer: -18.0,
  shower: -18.0,
};

/**
 * يتحقق مما إذا كان معرّف الوصفة معتمداً وموجوداً في قائمة الأصوات.
 * @param {string} id
 * @returns {boolean}
 */
function isValidRecipe(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(RECIPES, id);
}

const COPRIME_LOOP_LENGTHS = [97, 131, 173, 211];

/**
 * مولّد أرقام شبه عشوائية حتمي mulberry32.
 * @param {number|string} a بذرة التوليد
 * @returns {() => number}
 */
function mulberry32(a) {
  let s = (Math.abs(Math.floor(Number(a) || 0)) >>> 0) || 1;
  return function() {
    s |= 0;
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * حساب أطوال تكرار متباينة نسبياً للطبقات الصوتية الحقيقية (أعداد أولية نسبياً: 97, 131, 173, 211).
 * دالة صرفة تضمن عدم تطابق درزات التكرار للطبقات المختلفة عند تفعيل featAudioVariation.
 * @param {number[]} fileDurations مدد الملفات بالثواني
 * @param {object} [opts]
 * @param {boolean} [opts.featAudioVariation=true]
 * @returns {number[]}
 */
function computeLoopLengths(fileDurations, { featAudioVariation = true } = {}) {
  if (!Array.isArray(fileDurations) || fileDurations.length === 0) return [];
  if (featAudioVariation === false || fileDurations.length <= 1) {
    return fileDurations.map(d => Number(d) || 0);
  }

  const assigned = [];
  for (let i = 0; i < fileDurations.length; i++) {
    const rawDur = Number(fileDurations[i]) || 0;
    const cand = COPRIME_LOOP_LENGTHS[i % COPRIME_LOOP_LENGTHS.length];
    let len = rawDur >= cand ? cand : rawDur;

    // التأكد من عدم تطابق الطول مع أي طبقة سابقة
    if (assigned.includes(len) && len > 20) {
      const adjusted = len - 7;
      if (adjusted >= 16 && !assigned.includes(adjusted)) {
        len = adjusted;
      }
    }
    assigned.push(len);
  }
  return assigned;
}

const SLEEP_SAFE_PRESETS = [
  'washing_machine',
  'dryer_sound',
  'shower_sound',
  'summer_night_crickets',
  'deep_brown_noise',
  'rain_brown_noise',
  'ac_noise',
  'heater_fan',
];

/**
 * تخطيط أحداث صوتية نادرة وهادئة بشكل قطعي بالاعتماد على البذرة.
 * - كثافة: حدث كل 2-6 دقائق عشوائياً (فواصل بين 120 و 360 ثانية)
 * - أنواع: نار -> crackle، مطر -> gust، رعد -> distant_thunder (بلا تكرار إذا البرق متزامن)، أمواج/نهر -> swell
 * - سقف الكسب: gainDb <= +4، ولقوالب النوم/الأطفال max +2 dB وبدون crackle/thunder
 * @param {object} opts
 * @param {number|string} [opts.seed=1] بذرة التوليد العشوائي
 * @param {number} opts.durationSeconds مدة الصوت الكلية بالثواني
 * @param {string} [opts.presetId] معرف القالب الصوتي
 * @param {string} [opts.kind] نوع الصوت المخصص
 * @param {boolean} [opts.hasLightningSync=false] هل البرق متزامن بالفعل
 * @returns {Array<{ t: number, type: string, gainDb: number, durationSec: number }>}
 */
function planAmbientEvents({
  seed = 1,
  durationSeconds,
  presetId = '',
  kind,
  hasLightningSync = false,
} = {}) {
  const dur = Number(durationSeconds);
  if (!Number.isFinite(dur) || dur < 120) {
    return [];
  }

  const s = (Math.abs(Math.floor(Number(seed) || 0)) >>> 0) || 1;
  const rng = mulberry32(s);

  const pId = typeof presetId === 'string' ? presetId.toLowerCase().trim() : '';

  let isBabyFromMeta = false;
  try {
    const { isBabyPreset } = require('./ambientMeta');
    if (typeof isBabyPreset === 'function') {
      isBabyFromMeta = isBabyPreset(pId);
    }
  } catch {
    isBabyFromMeta = false;
  }

  const isBabyOrSleep = Boolean(
    pId.includes('noise') ||
    pId.includes('baby') ||
    pId.includes('womb') ||
    pId.includes('sleep') ||
    isBabyFromMeta ||
    SLEEP_SAFE_PRESETS.includes(pId)
  );

  let eventType = 'swell';
  const checkKind = (typeof kind === 'string' && kind.trim()) ? kind.toLowerCase().trim() : pId;

  if (checkKind.includes('fire') || checkKind.includes('campfire') || checkKind.includes('crackle')) {
    eventType = 'crackle';
  } else if (checkKind.includes('rain') || checkKind.includes('shower') || checkKind.includes('blizzard') || checkKind.includes('gust')) {
    eventType = 'gust';
  } else if (checkKind.includes('thunder')) {
    eventType = hasLightningSync ? 'gust' : 'distant_thunder';
  } else if (checkKind.includes('wave') || checkKind.includes('ocean') || checkKind.includes('river') || checkKind.includes('stream') || checkKind.includes('waterfall') || checkKind.includes('swell')) {
    eventType = 'swell';
  } else {
    eventType = 'swell';
  }

  // قوالب النوم والأطفال: يمنع منعاً باتاً الطقطقة (crackle) والرعد (thunder)
  if (isBabyOrSleep) {
    if (eventType === 'crackle' || eventType === 'distant_thunder') {
      eventType = 'swell';
    }
  }

  const events = [];
  // الفاصل بين 120 و 360 ثانية (2 إلى 6 دقائق)
  let currentT = 120 + rng() * 240;

  while (currentT < dur - 15 && events.length < 400) {
    const durationSec = Number((5.0 + rng() * 3.0).toFixed(1));
    const gainDb = isBabyOrSleep
      ? Number((0.5 + rng() * 1.5).toFixed(1)) // <= 2.0 dB
      : Number((1.0 + rng() * 3.0).toFixed(1)); // <= 4.0 dB

    events.push({
      t: Number(currentT.toFixed(1)),
      type: eventType,
      gainDb,
      durationSec,
    });

    const gap = 120 + rng() * 240;
    currentT += gap;
  }

  return events;
}

/**
 * يبني نص فلتر حجم الصوت (volume envelope) لتنفيذ الأحداث المخططة بنعومة دون قفزات مفاجئة.
 * هجوم ناعم attack >= 1.5ث وتلاشٍ تدريجي عبر eval=frame.
 * @param {Array<{ t: number, gainDb: number, durationSec: number }>} events
 * @returns {string}
 */
function buildEventsVolumeFilter(events) {
  if (!Array.isArray(events) || events.length === 0) {
    return '';
  }
  const terms = [];
  const list = events.slice(0, 400);
  for (const ev of list) {
    if (!ev || typeof ev.t !== 'number' || typeof ev.gainDb !== 'number') continue;
    const t0 = Number(ev.t.toFixed(2));
    const D = Number((Number(ev.durationSec) || 6).toFixed(2));
    const A = Math.max(1.5, Number((D * 0.35).toFixed(2)));
    const t1 = Number((t0 + A).toFixed(2));
    const t2 = Number((t0 + D).toFixed(2));
    const R = Number((D - A).toFixed(2));
    const gLinear = Number((Math.pow(10, Math.min(4, Math.max(0, ev.gainDb)) / 20) - 1).toFixed(4));
    if (gLinear <= 0) continue;

    terms.push(`between(t\\,${t0}\\,${t1})*${gLinear}*(t-${t0})/${A}+between(t\\,${t1}\\,${t2})*${gLinear}*(1-(t-${t1})/${R})`);
  }
  if (terms.length === 0) return '';
  const BATCH_SIZE = 20;
  const filters = [];
  for (let i = 0; i < terms.length; i += BATCH_SIZE) {
    const chunk = terms.slice(i, i + BATCH_SIZE);
    filters.push(`volume='1+${chunk.join('+')}':eval=frame`);
  }
  return filters.join(',');
}

/**
 * يبني وسائط الإدخال وسلسلة فلاتر توليد ودمج الصوت لمخرجات الأمبيانت.
 * @param {object} opts
 * @param {string[]} [opts.recipes=[]] مصفوفة معرّفات وصفات الأصوات
 * @param {string[]} [opts.files=[]] مصفوفة مسارات ملفات صوتية خارجية
 * @param {number} opts.durationSeconds مدة الصوت بالثواني
 * @param {number} [opts.startInputIndex=1] فهرس بدء إدخالات الملفات بـ ffmpeg
 * @param {number[]} [opts.fileLufs=[]]
 * @param {number} [opts.seedOffset=0]
 * @param {boolean} [opts.fades=true]
 * @param {string} [opts.intensity]
 * @param {boolean} [opts.stereo3d=false]
 * @param {boolean|object|string} [opts.smartSleep=false]
 * @param {boolean} [opts.featAudioVariation=true]
 * @param {Array} [opts.events=[]]
 * @returns {{ inputArgs: string[], filterParts: string[], outLabel: string }|null}
 */
function buildAmbientAudio({
  recipes = [],
  files = [],
  durationSeconds,
  startInputIndex = 1,
  fileLufs = [],
  seedOffset = 0,
  fades = true,
  intensity,
  stereo3d = false,
  smartSleep = false,
  featAudioVariation = true,
  events = [],
} = {}) {
  const recipeList = Array.isArray(recipes) ? recipes : [];
  const fileList = Array.isArray(files) ? files : [];

  if (recipeList.length === 0 && fileList.length === 0) {
    return null;
  }

  for (const r of recipeList) {
    if (!isValidRecipe(r)) {
      throw new Error(`وصفة صوت غير معروفة: "${r}". يرجى اختيار أحد الأصوات المعتمدة.`);
    }
  }

  const dur = Number(durationSeconds);
  if (!Number.isFinite(dur) || dur <= 0) {
    throw new Error(`مدة الصوت غير صالحة (${durationSeconds}). يجب تحديد قيمة عددية موجبة بالثواني.`);
  }

  if (fileList.length > 0 && (!Number.isSafeInteger(startInputIndex) || startInputIndex < 0)) {
    throw new Error('فهرس ملف الصوت غير صالح.');
  }

  const inputArgs = [];
  for (const f of fileList) {
    inputArgs.push('-protocol_whitelist', 'file,crypto,data', '-stream_loop', '-1', '-i', f);
  }

  const filterParts = [];
  const M = recipeList.length + fileList.length;
  const mLog = 10 * Math.log10(M);
  const sOffset = Number.isFinite(Number(seedOffset)) ? Number(seedOffset) : 0;

  let burstFactor = 1;
  if (intensity === 'light') {
    burstFactor = 0.55;
  } else if (intensity === 'heavy') {
    burstFactor = 1.5;
  }

  // جدول مواضع الطبقات في فضاء الستيريو ثلاثي الأبعاد: الطبقة الأساسية (c=0) قريبة من الوسط (0.12) لمنع ميل الميزان، والطبقات الأخف موزعة يمين/شمال بالتناوب
  const POS_LIST = [0.12, -0.5, 0.45, -0.3, 0.25];

  // 1. توليد ودمج سلاسل كل وصفة صوت اصطناعية إلى [rK] مع تطبيق كسب الجهارة المستهدفة
  for (let k = 0; k < recipeList.length; k++) {
    const rId = recipeList[k];
    const rLufs = (RECIPE_LUFS[rId] != null && Number.isFinite(RECIPE_LUFS[rId]))
      ? RECIPE_LUFS[rId]
      : AMBIENT_DEFAULT_FILE_LUFS;
    const g_dB = AMBIENT_TARGET_LUFS - mLog - rLufs;
    const clampedG = Math.max(-24, Math.min(24, g_dB));
    const linearGain = Math.pow(10, clampedG / 20).toFixed(4);

    if (stereo3d) {
      const leftChains = RECIPES[rId](dur, sOffset, burstFactor);
      const rightChains = RECIPES[rId](dur, sOffset + 7919, burstFactor);

      for (let c = 0; c < leftChains.length; c++) {
        const pos = POS_LIST[c % 5];
        const absPos = Math.abs(pos);
        const farGain = Number((1 - 0.5 * absPos).toFixed(4));
        const farDelayMs = Number((0.2 + 0.4 * absPos).toFixed(4));
        const farFilter = `volume=${farGain},adelay=delays=${farDelayMs}:all=1,lowpass=f=6500`;

        let leftFilter;
        let rightFilter;

        if (pos < 0) {
          // سالب = يسار: الأذن القريبة هي اليسار (كسب 1)، البعيدة هي اليمين
          leftFilter = `${leftChains[c]}[r${k}_l${c}]`;
          rightFilter = `${rightChains[c]},${farFilter}[r${k}_r${c}]`;
        } else {
          // موجب أو صفر = يمين: الأذن القريبة هي اليمين (كسب 1)، البعيدة هي اليسار
          leftFilter = `${leftChains[c]},${farFilter}[r${k}_l${c}]`;
          rightFilter = `${rightChains[c]}[r${k}_r${c}]`;
        }

        filterParts.push(leftFilter);
        filterParts.push(rightFilter);

        if (leftChains.length === 1) {
          filterParts.push(`[r${k}_l0][r${k}_r0]join=inputs=2:channel_layout=stereo,volume=${linearGain}[r${k}]`);
        } else {
          filterParts.push(`[r${k}_l${c}][r${k}_r${c}]join=inputs=2:channel_layout=stereo[r${k}_layer${c}]`);
        }
      }

      if (leftChains.length > 1) {
        const labels = leftChains.map((_, c) => `[r${k}_layer${c}]`).join('');
        filterParts.push(`${labels}amix=inputs=${leftChains.length}:normalize=0,volume=${linearGain}[r${k}]`);
      }
    } else {
      const chains = RECIPES[rId](dur, sOffset, burstFactor);
      if (chains.length === 1) {
        filterParts.push(`${chains[0]},volume=${linearGain}[r${k}]`);
      } else {
        for (let c = 0; c < chains.length; c++) {
          filterParts.push(`${chains[c]}[r${k}_s${c}]`);
        }
        const labels = chains.map((_, c) => `[r${k}_s${c}]`).join('');
        filterParts.push(`${labels}amix=inputs=${chains.length}:normalize=0,volume=${linearGain}[r${k}]`);
      }
    }
  }

  // 2. معالجة وتنسيق كل ملف صوت خارجي إلى [fJ] مع تطبيق كسب الجهارة المستهدفة
  const fileLufsList = Array.isArray(fileLufs) ? fileLufs : [];
  for (let j = 0; j < fileList.length; j++) {
    const rawLufs = fileLufsList[j];
    const fLufs = (rawLufs != null && Number.isFinite(Number(rawLufs)))
      ? Number(rawLufs)
      : AMBIENT_DEFAULT_FILE_LUFS;
    const g_dB = AMBIENT_TARGET_LUFS - mLog - fLufs;
    const clampedG = Math.max(-24, Math.min(24, g_dB));
    const linearGain = Math.pow(10, clampedG / 20).toFixed(4);

    filterParts.push(
      `[${startInputIndex + j}:a]aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${linearGain}[f${j}]`
    );
  }

  // 3. تجميع كل مسارات الصوت الناتجة
  const allSources = [];
  for (let k = 0; k < recipeList.length; k++) {
    allSources.push(`[r${k}]`);
  }
  for (let j = 0; j < fileList.length; j++) {
    allSources.push(`[f${j}]`);
  }

  const F = Math.min(3, dur / 4);
  const fadeOutStart = dur - F;
  const outLabel = 'aout';

  const fSec = Number(F.toFixed(3));
  const fadeOutSec = Number(fadeOutStart.toFixed(3));

  let sleepPart = '';
  if (smartSleep && dur >= SMART_SLEEP_MIN_SECONDS) {
    sleepPart = `,${resolveSmartSleepFilter(smartSleep)}`;
  }

  const isVariation = featAudioVariation !== false;
  const limiterStr = isVariation
    ? 'aresample=192000,alimiter=limit=0.708:attack=5:release=100:level=disabled,aresample=48000'
    : 'alimiter=limit=0.79:attack=5:release=100:level=disabled';

  const evFilterStr = (isVariation && Array.isArray(events) && events.length > 0)
    ? buildEventsVolumeFilter(events)
    : '';
  const evFilter = evFilterStr ? `,${evFilterStr}` : '';

  const padStereo3d = stereo3d ? ',asetnsamples=n=4096:p=0' : '';
  const masterTail = fades
    ? `afade=t=in:st=0:d=${fSec},afade=t=out:st=${fadeOutSec}:d=${fSec}${evFilter},${limiterStr}${sleepPart},aformat=sample_fmts=fltp:channel_layouts=stereo${padStereo3d}[${outLabel}]`
    : `${evFilter ? evFilter.slice(1) + ',' : ''}${limiterStr}${sleepPart},aformat=sample_fmts=fltp:channel_layouts=stereo${padStereo3d}[${outLabel}]`;

  if (M === 1) {
    filterParts.push(`${allSources[0]}${masterTail}`);
  } else {
    filterParts.push(`${allSources.join('')}amix=inputs=${M}:normalize=0,${masterTail}`);
  }

  return {
    inputArgs,
    filterParts,
    outLabel,
  };
}

/**
 * يتحقق من سلامة وصلاحية ملف صوت خارجي عبر ffprobe.
 * لا يرمي استثناءات أبداً ويرجع كائناً واضحاً.
 * @param {string} filePath مسار الملف الصوتي
 * @returns {Promise<{ ok: boolean, durationSeconds: number, error: string|null }>}
 */
async function validateAudioFile(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return { ok: false, durationSeconds: 0, error: 'مسار ملف الصوت غير صالح.' };
  }

  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) {
      return { ok: false, durationSeconds: 0, error: 'المسار المحدد ليس ملفاً عادياً.' };
    }
  } catch {
    return { ok: false, durationSeconds: 0, error: 'ملف الصوت غير موجود.' };
  }

  return new Promise((resolve) => {
    execFile(
      'ffprobe',
      [
        '-protocol_whitelist', 'file',
        '-v', 'error',
        '-select_streams', 'a:0',
        '-show_entries', 'stream=codec_type,duration:format=duration',
        '-of', 'json',
        filePath,
      ],
      { timeout: 15_000 },
      (err, stdout) => {
        if (err) {
          return resolve({
            ok: false,
            durationSeconds: 0,
            error: `تعذر فحص ملف الصوت عبر ffprobe: ${err.message}`,
          });
        }

        let parsed;
        try {
          parsed = JSON.parse(stdout || '{}');
        } catch {
          return resolve({
            ok: false,
            durationSeconds: 0,
            error: 'تعذر قراءة بيانات ملف الصوت من ffprobe.',
          });
        }

        const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
        const hasAudioStream = streams.length > 0 && streams[0].codec_type === 'audio';
        if (!hasAudioStream) {
          return resolve({
            ok: false,
            durationSeconds: 0,
            error: 'الملف لا يحتوي على مسار صوتي صالح.',
          });
        }

        const formatDur = parsed.format && parsed.format.duration ? parseFloat(parsed.format.duration) : NaN;
        const streamDur = streams[0] && streams[0].duration ? parseFloat(streams[0].duration) : NaN;
        const dur = Number.isFinite(formatDur) && formatDur > 0
          ? formatDur
          : (Number.isFinite(streamDur) && streamDur > 0 ? streamDur : 0);

        if (dur <= 0) {
          return resolve({
            ok: false,
            durationSeconds: 0,
            error: 'مدة ملف الصوت غير صالحة أو تساوي صفراً.',
          });
        }

        return resolve({
          ok: true,
          durationSeconds: dur,
          error: null,
        });
      }
    );
  });
}

/**
 * يستخرج قيمة الجهارة المتكاملة (LUFS) من آخر قسم Summary في مخرجات ebur128.
 * دالة صرفة ترجع رقماً أو null ولا ترمي أي استثناءات.
 * @param {string} stderrText
 * @returns {number|null}
 */
function parseIntegratedLufs(stderrText) {
  if (typeof stderrText !== 'string' || !stderrText) {
    return null;
  }
  const summaryIndex = stderrText.lastIndexOf('Summary:');
  const targetText = summaryIndex !== -1 ? stderrText.slice(summaryIndex) : stderrText;
  const matches = [...targetText.matchAll(/I:\s*(-?[\d.]+)\s*LUFS/gi)];
  if (matches.length === 0) {
    return null;
  }
  const lastMatch = matches[matches.length - 1];
  const val = parseFloat(lastMatch[1]);
  return Number.isFinite(val) ? val : null;
}

/**
 * يقيس جهارة ملف صوتي خارجي عبر ebur128 باستخدام ffmpeg.
 * لا يرمي أي استثناء ويرجع null عند حدوث أي خطأ أو فشل.
 * @param {string} filePath مسار الملف الصوتي
 * @param {object} [opts]
 * @param {number} [opts.seconds=180] مدة الفحص بالثواني
 * @returns {Promise<number|null>}
 */
async function measureFileLufs(filePath, { seconds = 180 } = {}) {
  if (!filePath || typeof filePath !== 'string') {
    return null;
  }
  const sec = Number(seconds);
  const tSec = Number.isFinite(sec) && sec > 0 ? String(sec) : '180';

  return new Promise((resolve) => {
    try {
      execFile(
        'ffmpeg',
        [
          '-hide_banner',
          '-nostats',
          '-t', tSec,
          '-protocol_whitelist', 'file',
          '-i', filePath,
          '-af', 'ebur128=peak=true',
          '-f', 'null',
          '-',
        ],
        { timeout: 60_000 },
        (err, _stdout, stderr) => {
          if (err) {
            return resolve(null);
          }
          const lufs = parseIntegratedLufs(stderr || '');
          resolve(lufs);
        }
      );
    } catch {
      resolve(null);
    }
  });
}

/**
 * يستخرج قيمة RMS بالديسيبل لكل قناة من مخرجات astats (measure_overall=none:measure_perchannel=RMS_level).
 * دالة صرفة ترجع مصفوفة [rmsL, rmsR] أو null إذا كانت أي قيمة مفقودة أو غير صالحة.
 * @param {string} stderrText
 * @returns {[number, number]|null}
 */
function parseChannelRms(stderrText) {
  if (typeof stderrText !== 'string' || !stderrText) {
    return null;
  }
  const ch1Matches = [...stderrText.matchAll(/Channel:\s*1\b(?:(?!Channel\s*:)[\s\S])*?RMS\s*level\s*dB:\s*(-?[\d.]+)/gi)];
  const ch2Matches = [...stderrText.matchAll(/Channel:\s*2\b(?:(?!Channel\s*:)[\s\S])*?RMS\s*level\s*dB:\s*(-?[\d.]+)/gi)];

  if (ch1Matches.length === 0 || ch2Matches.length === 0) {
    return null;
  }

  const val1 = parseFloat(ch1Matches[ch1Matches.length - 1][1]);
  const val2 = parseFloat(ch2Matches[ch2Matches.length - 1][1]);

  if (!Number.isFinite(val1) || !Number.isFinite(val2)) {
    return null;
  }

  return [val1, val2];
}

/**
 * يقيس فرق التوازن بين القناتين (يسار - يمين بالديسيبل) عبر astats باستخدام ffmpeg.
 * لا يرمي أي استثناء ويرجع null عند حدوث أي خطأ أو فشل أو فقدان إحدى القناتين.
 * @param {string} filePath مسار الملف الصوتي
 * @param {object} [opts]
 * @param {number} [opts.seconds=120] مدة الفحص بالثواني
 * @returns {Promise<number|null>} rmsL - rmsR (dB) أو null
 */
async function measureChannelBalance(filePath, { seconds = 120 } = {}) {
  if (!filePath || typeof filePath !== 'string') {
    return null;
  }
  const sec = Number(seconds);
  const tSec = Number.isFinite(sec) && sec > 0 ? String(sec) : '120';

  return new Promise((resolve) => {
    try {
      execFile(
        'ffmpeg',
        [
          '-hide_banner',
          '-nostats',
          '-t', tSec,
          '-protocol_whitelist', 'file',
          '-i', filePath,
          '-af', 'astats=measure_overall=none:measure_perchannel=RMS_level',
          '-f', 'null',
          '-',
        ],
        { timeout: 60_000 },
        (err, _stdout, stderr) => {
          if (err) {
            return resolve(null);
          }
          const rms = parseChannelRms(stderr || '');
          if (!rms || rms.length < 2) {
            return resolve(null);
          }
          const diff = rms[0] - rms[1];
          return resolve(Number.isFinite(diff) ? diff : null);
        }
      );
    } catch {
      resolve(null);
    }
  });
}

const SLEEP_SAFE_MAX_JUMP_LU = 6;

/**
 * يستخرج قيم الجهارة اللحظية (Momentary loudness - M:) كل 100ms من مخرجات ebur128=framelog=verbose.
 * دالة صرفة تتجاهل -inf والقيم الأقل من -70 LUFS وترجع مصفوفة أرقام، ولا ترمي استثناءات.
 * @param {string} stderrText
 * @returns {number[]}
 */
function parseMomentaryLoudness(stderrText) {
  if (typeof stderrText !== 'string' || !stderrText) {
    return [];
  }
  const results = [];
  const regex = /\bM:\s*([-+]?\d+(?:\.\d+)?|[-+]?inf)\b/gi;
  let match;
  while ((match = regex.exec(stderrText)) !== null) {
    const raw = match[1].toLowerCase();
    if (raw.includes('inf')) {
      continue;
    }
    const val = parseFloat(raw);
    if (Number.isFinite(val) && val >= -70) {
      results.push(val);
    }
  }
  return results;
}

/**
 * يستخرج قيمة ذروة الصوت (True peak أو Peak بالديسيبل dBFS) من قسم Summary في مخرجات ebur128.
 * دالة صرفة ترجع رقماً أو null ولا ترمي استثناءات.
 * @param {string} stderrText
 * @returns {number|null}
 */
function parseEbur128Peak(stderrText) {
  if (typeof stderrText !== 'string' || !stderrText) {
    return null;
  }
  const summaryIndex = stderrText.lastIndexOf('Summary:');
  const targetText = summaryIndex !== -1 ? stderrText.slice(summaryIndex) : stderrText;
  const matches = [...targetText.matchAll(/Peak:\s*([+-]?[\d.]+)\s*dBFS/gi)];
  if (matches.length === 0) {
    return null;
  }
  const vals = matches.map(m => parseFloat(m[1])).filter(Number.isFinite);
  if (vals.length === 0) {
    return null;
  }
  return Math.max(...vals);
}

/**
 * حساب الوسيط الرياضي (median) لمصفوفة أرقام.
 * @param {number[]} arr
 * @returns {number}
 */
function calculateMedian(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  if (s.length % 2 === 0) {
    return (s[mid - 1] + s[mid]) / 2;
  }
  return s[mid];
}

/**
 * يقيس أكبر قفزة جهارة فجائية (LU) مقارنة بالوسيط للـ 30 ثانية السابقة (300 نقطة).
 * دالة صرفة تخفف المعالجة بخطوة 5 قيم وترجع أكبر فرق.
 * @param {number[]} values مصفوفة قيم الجهارة اللحظية
 * @param {number} [windowSec=30] نافذة الوسيط السابقة بالثواني (افتراضياً 30 ثانية = 300 قيمة)
 * @returns {number} أقصى قفزة جهارة بالـ LU
 */
function maxLoudnessJump(values, windowSec = 30) {
  if (!Array.isArray(values) || values.length < 2) {
    return 0;
  }
  const windowSize = Math.max(1, Math.round((Number(windowSec) || 30) * 10));
  const step = 5;
  let maxJump = 0;

  const indices = [];
  for (let i = step; i < values.length; i += step) {
    indices.push(i);
  }
  if (indices.length === 0 && values.length > 1) {
    indices.push(values.length - 1);
  }

  for (const i of indices) {
    const val = values[i];
    if (!Number.isFinite(val)) continue;
    const start = Math.max(0, i - windowSize);
    const window = values.slice(start, i);
    if (window.length === 0) continue;

    const med = calculateMedian(window);
    const jump = val - med;
    if (jump > maxJump) {
      maxJump = jump;
    }
  }

  return Number(maxJump.toFixed(2));
}

/**
 * يقيس سلامة النوم لملف صوتي: أقصى قفزة جهارة فجائية (LU) وأعلى ذروة حقيقية (dBFS).
 * لا يرمي أي استثناء ويرجع null عند حدوث أي خطأ أو فشل.
 * @param {string} filePath مسار الملف الصوتي
 * @param {object} [opts]
 * @param {number} [opts.startSeconds=0] ثانية بدء القياس
 * @param {number} [opts.seconds=600] مدة القياس بالثواني
 * @returns {Promise<{ maxJumpLU: number, peakDb: number }|null>}
 */
async function measureSleepSafety(filePath, { startSeconds = 0, seconds = 600 } = {}) {
  if (!filePath || typeof filePath !== 'string') {
    return null;
  }

  const startSec = Number(startSeconds);
  const sec = Number(seconds);
  const tSec = Number.isFinite(sec) && sec > 0 ? String(sec) : '600';

  const ffmpegArgs = [
    '-hide_banner',
    '-nostats',
    '-loglevel', 'verbose',
  ];

  if (Number.isFinite(startSec) && startSec > 0) {
    ffmpegArgs.push('-ss', String(startSec));
  }

  ffmpegArgs.push(
    '-t', tSec,
    '-protocol_whitelist', 'file',
    '-i', filePath,
    '-af', 'ebur128=peak=true:framelog=verbose',
    '-f', 'null',
    '-'
  );

  return new Promise((resolve) => {
    try {
      execFile(
        'ffmpeg',
        ffmpegArgs,
        { timeout: 120_000, maxBuffer: 50 * 1024 * 1024 },
        (err, _stdout, stderr) => {
          if (err) {
            return resolve(null);
          }
          const stderrText = stderr || '';
          const values = parseMomentaryLoudness(stderrText);
          const peakDb = parseEbur128Peak(stderrText);

          if (values.length === 0 || peakDb === null) {
            return resolve(null);
          }

          const maxJumpLU = maxLoudnessJump(values, 30);
          return resolve({ maxJumpLU, peakDb });
        }
      );
    } catch {
      resolve(null);
    }
  });
}

/**
 * يبني وسائط أمر ffmpeg لإنتاج وحدة تكرار صوتية سلسة بدون طقطقة عبر التلاشي المتقاطع.
 * دالة صرفة ترجع مصفوفة الوسائط أو null للملفات الأقصر من 4 أضعاف التلاشي، ولا ترمي استثناءات.
 * @param {object} opts
 * @param {string} opts.inputPath مسار الملف الصوتي الأصلي
 * @param {string} opts.outputPath مسار ملف وحدة التكرار الناتج
 * @param {number} opts.durationSeconds مدة الملف بالثواني
 * @param {number} [opts.crossfadeSeconds=2] مدة التلاشي المتقاطع بالثواني
 * @param {number} [opts.gainDb] كسب اختياري بالديسيبل لتوحيد الجهارة
 * @param {number} [opts.balanceDb] فرق التوازن بين القناتين (يسار - يمين بالديسيبل)
 * @param {boolean} [opts.sleepSafe=true] تنعيم القفزات وحماية النوم بالضغط والحد
 * @returns {string[]|null}
 */
function buildSeamlessLoopArgs({
  inputPath,
  outputPath,
  durationSeconds,
  crossfadeSeconds = 2,
  gainDb,
  balanceDb,
  sleepSafe = true,
} = {}) {
  if (!inputPath || typeof inputPath !== 'string' || !outputPath || typeof outputPath !== 'string') {
    return null;
  }
  const L = Number(durationSeconds);
  const X = Number(crossfadeSeconds);
  if (!Number.isFinite(L) || !Number.isFinite(X) || X <= 0 || L < 4 * X) {
    return null;
  }

  const endMid = Number((L - X).toFixed(4));
  const lNum = Number(L.toFixed(4));
  const xNum = Number(X.toFixed(4));

  const applyGain = Number.isFinite(gainDb) && Math.abs(gainDb) >= 0.1;
  const applyBalance = typeof balanceDb === 'number' && Number.isFinite(balanceDb) && Math.abs(balanceDb) >= 0.3;

  // تراكب الذيل والرأس عبر acrossfade ينتج وحدة بطول L-X تتصل نهايتها ببدايتها بدون طقطقة
  const filterParts = [
    `[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asplit=3[a1][a2][a3]`,
    `[a1]atrim=start=${xNum}:end=${endMid},asetpts=PTS-STARTPTS[mid]`,
    `[a2]atrim=start=${endMid}:end=${lNum},asetpts=PTS-STARTPTS[tl]`,
    `[a3]atrim=start=0:end=${xNum},asetpts=PTS-STARTPTS[hd]`,
    `[tl][hd]acrossfade=d=${xNum}:c1=qsin:c2=qsin[xf]`,
  ];

  const postFilters = [];
  if (applyGain) {
    postFilters.push(`volume=${gainDb.toFixed(2)}dB`);
  }
  if (applyBalance) {
    const clampedBal = Math.max(-6, Math.min(6, balanceDb));
    const gL = Math.pow(10, -clampedBal / 40).toFixed(4);
    const gR = Math.pow(10, clampedBal / 40).toFixed(4);
    postFilters.push(`pan=stereo|c0=${gL}*c0|c1=${gR}*c1`);
  }
  if (sleepSafe) {
    postFilters.push('acompressor=threshold=0.125:ratio=3:attack=15:release=900:knee=6:makeup=1');
    postFilters.push('alimiter=limit=0.708:attack=5:release=200');
  }

  if (postFilters.length > 0) {
    filterParts.push(`[mid][xf]concat=n=2:v=0:a=1[u0]`);
    filterParts.push(`[u0]${postFilters.join(',')}[u]`);
  } else {
    filterParts.push(`[mid][xf]concat=n=2:v=0:a=1[u]`);
  }

  const filter = filterParts.join('; ');

  const isFlac = outputPath.toLowerCase().endsWith('.flac');
  const codecArgs = isFlac
    ? ['-c:a', 'flac']
    : ['-c:a', 'pcm_f32le'];

  return [
    '-y',
    '-protocol_whitelist', 'file',
    '-i', inputPath,
    '-filter_complex', filter,
    '-map', '[u]',
    ...codecArgs,
    '-ar', '48000',
    '-ac', '2',
    outputPath,
  ];
}

/**
 * يبني سلسلة معالجة الذيل الصوتي المشتركة (تلاشي البداية والنهاية، النوم الذكي، والحد الأقصى).
 * @param {object} opts
 * @param {string} opts.inputLabel وسم مدخل الصوت (مثال: '0:a' أو 'x2')
 * @param {number} opts.durationSeconds مدة الصوت الكلية بالثواني
 * @param {boolean|object|string} [opts.smartSleep=false] خيار النوم الذكي
 * @param {string} [opts.outLabel='aout'] وسم المخرج
 * @param {boolean} [opts.exactTrim=false] هل يسبق الذيل بقص دقيق للمدة
 * @param {boolean} [opts.featAudioVariation=true]
 * @param {Array} [opts.events=[]]
 * @returns {string}
 */
function buildMasterAudioTail({
  inputLabel,
  durationSeconds,
  smartSleep = false,
  outLabel = 'aout',
  exactTrim = false,
  featAudioVariation = true,
  events = [],
} = {}) {
  const dur = Number(durationSeconds);
  const F = Math.min(3, dur / 4);
  const fadeOutStart = dur - F;
  const fSec = Number(F.toFixed(3));
  const fadeOutSec = Number(fadeOutStart.toFixed(3));

  let sleepPart = '';
  if (smartSleep && dur >= SMART_SLEEP_MIN_SECONDS) {
    sleepPart = `,${resolveSmartSleepFilter(smartSleep)}`;
  }

  const inTag = typeof inputLabel === 'string'
    ? (inputLabel.startsWith('[') ? inputLabel : `[${inputLabel}]`)
    : '';
  const invalidLabel = value =>
    typeof value !== 'string' || value.length === 0 ||
    /[\[\]\\'\x00-\x1f]/.test(value);
  if (!inTag.endsWith(']') ||
      invalidLabel(inTag.slice(1, -1)) ||
      invalidLabel(outLabel)) {
    throw new Error('وسم مسار الصوت غير صالح.');
  }
  const trimFilter = exactTrim ? `atrim=0:${dur},asetpts=N/SR/TB,` : '';

  const isVariation = featAudioVariation !== false;
  const limiterStr = isVariation
    ? 'aresample=192000,alimiter=limit=0.708:attack=5:release=100:level=disabled,aresample=48000'
    : 'alimiter=limit=0.79:attack=5:release=100:level=disabled';

  const evFilterStr = (isVariation && Array.isArray(events) && events.length > 0)
    ? buildEventsVolumeFilter(events)
    : '';
  const evFilter = evFilterStr ? `,${evFilterStr}` : '';

  return `${inTag}${trimFilter}aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=${fSec},afade=t=out:st=${fadeOutSec}:d=${fSec}${evFilter},${limiterStr}${sleepPart},aformat=sample_fmts=fltp:channel_layouts=stereo[${outLabel}]`;
}

/**
 * يبني فلتر تلاشي الدخول والخروج والحد النهائي لوحدة تكرار صوتية ممتدة.
 * @param {object} opts
 * @param {number} [opts.inputIndex=0] فهرس مدخل الصوت في ffmpeg
 * @param {number} opts.durationSeconds مدة الصوت الكلية بالثواني
 * @param {string} [opts.outLabel='aout'] وسم المخرج
 * @param {boolean|object|string} [opts.smartSleep=false]
 * @param {boolean} [opts.featAudioVariation=true]
 * @param {Array} [opts.events=[]]
 * @returns {{ filter: string, filterParts: string[], outLabel: string }}
 */
function buildLoopedAudioTail({ inputIndex = 0, durationSeconds, outLabel = 'aout', smartSleep = false, featAudioVariation = true, events = [] } = {}) {
  const idx = inputIndex != null ? inputIndex : 0;
  const filter = buildMasterAudioTail({
    inputLabel: `${idx}:a`,
    durationSeconds,
    smartSleep,
    outLabel,
    exactTrim: false,
    featAudioVariation,
    events,
  });
  return {
    filter,
    filterParts: [filter],
    outLabel,
  };
}

/**
 * يبني فلتر ليلة متطورة: دمج 3 وحدات صوتية بانتقالات متقاطعة ناعمة بقدرة متساوية (c1=qsin:c2=qsin).
 * @param {object} opts
 * @param {number[]} [opts.inputIndexes=[1, 2, 3]] فهارس مدخلات الصوت الثلاثة بـ ffmpeg
 * @param {number} opts.durationSeconds مدة الصوت الكلية بالثواني
 * @param {number} [opts.crossfadeSeconds=60] مدة التلاشي المتقاطع بالثواني (أقصى قيمة يدعمها acrossfade بـ ffmpeg هي 60 ثانية)
 * @param {boolean|object|string} [opts.smartSleep=false] خيار النوم الذكي
 * @param {string} [opts.outLabel='aout'] وسم المخرج
 * @param {boolean} [opts.featAudioVariation=true]
 * @param {Array} [opts.events=[]]
 * @returns {{ filter: string, filterParts: string[], outLabel: string }}
 */
function buildEvolvingAudioTail({
  inputIndexes = [1, 2, 3],
  durationSeconds,
  crossfadeSeconds = 60,
  smartSleep = false,
  outLabel = 'aout',
  featAudioVariation = true,
  events = [],
} = {}) {
  const dur = Number(durationSeconds);
  const xf = Math.min(60, Math.max(1, Number(crossfadeSeconds) || 60));
  const p = dur / 3;
  const stageDur = p + xf;
  const idxs = Array.isArray(inputIndexes) && inputIndexes.length >= 3 ? inputIndexes : [1, 2, 3];
  for (let i = 0; i < 3; i++) {
    if (!Number.isSafeInteger(idxs[i]) || idxs[i] < 0) {
      throw new Error('فهرس ملف الصوت غير صالح.');
    }
  }

  const filterParts = [
    `[${idxs[0]}:a]atrim=0:${stageDur},asetpts=N/SR/TB[e0]`,
    `[${idxs[1]}:a]atrim=0:${stageDur},asetpts=N/SR/TB[e1]`,
    `[${idxs[2]}:a]atrim=0:${stageDur},asetpts=N/SR/TB[e2]`,
    `[e0][e1]acrossfade=d=${xf}:c1=qsin:c2=qsin[x1]`,
    `[x1][e2]acrossfade=d=${xf}:c1=qsin:c2=qsin[x2]`,
    buildMasterAudioTail({
      inputLabel: 'x2',
      durationSeconds: dur,
      smartSleep,
      outLabel,
      exactTrim: true,
      featAudioVariation,
      events,
    }),
  ];

  const filter = filterParts.join('; ');
  return {
    filter,
    filterParts: [filter],
    outLabel,
  };
}

const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac'];

module.exports = {
  SAMPLE_RATE,
  SOUND_CATALOG,
  RECIPES,
  RECIPE_LUFS,
  isValidRecipe,
  buildAmbientAudio,
  validateAudioFile,
  measureFileLufs,
  parseIntegratedLufs,
  parseChannelRms,
  measureChannelBalance,
  buildSeamlessLoopArgs,
  buildMasterAudioTail,
  buildLoopedAudioTail,
  buildEvolvingAudioTail,
  AUDIO_EXTENSIONS,
  INTENSITIES,
  pickIntensity,
  intensityLabel,
  smartSleepFilter,
  SMART_SLEEP_MIN_SECONDS,
  parseMomentaryLoudness,
  maxLoudnessJump,
  measureSleepSafety,
  SLEEP_SAFE_MAX_JUMP_LU,
  mulberry32,
  COPRIME_LOOP_LENGTHS,
  computeLoopLengths,
  SLEEP_SAFE_PRESETS,
  planAmbientEvents,
  buildEventsVolumeFilter,
};

