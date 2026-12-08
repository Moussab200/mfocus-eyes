// مولد بيانات النشر الصرف لفيديوهات الأمبيانت الطويلة (Ambient Metadata Generator)
// كود صرف ونقي بدون أي اعتمادية على Electron أو نظام الملفات fs أو استدعاءات شبكة/ذكاء اصطناعي.
// يدعم توليد العناوين، الأوصاف، الكلمات المفتاحية (Tags)، الهاشتاغات، ونصائح النشر بالعربية والإنجليزية بشكل قطعي (Deterministic).

const { AMBIENT_PRESETS } = require('./config');

function loadPrefsSafe() {
  try {
    const { loadPrefs } = require('./prefs');
    return typeof loadPrefs === 'function' ? loadPrefs() : null;
  } catch {
    return null;
  }
}

const YT_MAX_SECONDS = 43140;

const DECOR_PRESET_IDS = new Set(['fireplace', 'home_fireplace', 'campfire', 'candle', 'blizzard_cabin']);

function isDecorPreset(presetId) {
  if (!presetId) return false;
  if (Array.isArray(AMBIENT_PRESETS)) {
    const p = AMBIENT_PRESETS.find(x => x && x.id === presetId);
    if (p && p.decor !== undefined) return p.decor === true;
  }
  return DECOR_PRESET_IDS.has(presetId);
}

function isBabyPreset(presetId) {
  if (!presetId || typeof presetId !== 'string') return false;
  const p = presetId.trim().toLowerCase();
  return p === 'baby_sleep' || p.startsWith('baby_') || p.startsWith('womb') || p === 'washing_machine' || p === 'dryer_sound';
}

/**
 * جدول السمات والكلمات المفتاحية لكل مشهد أمبيانت
 */
const THEMES = {
  fireplace: {
    defaultLabelAr: 'مدفأة كلاسيكية',
    defaultLabelEn: 'Classic Fireplace',
    tagsAr: [
      'مدفأة', 'صوت المدفأة', 'نار الحطب', 'فرقعة الحطب',
      'أصوات المدفأة للاسترخاء', 'مدفأة كلاسيكية', 'أصوات النار', 'نار هادئة',
    ],
    tagsEn: [
      'fireplace', 'fireplace sounds', 'crackling fireplace', 'burning wood',
      'fire sounds', 'cozy fireplace', 'crackling fire', 'warm fireplace',
    ],
    hashtagsAr: [
      '#صوت_المدفأة', '#حطب_يحترق', '#مدفأة_الشتاء',
      '#أصوات_للنوم', '#استرخاء', '#نوم_عميق', '#هدوء', '#أجواء_مريحة',
    ],
    hashtagsEn: [
      '#FireplaceSounds', '#CracklingFire', '#CozyFireplace',
      '#SleepSounds', '#Relaxation', '#DeepSleep', '#Calm', '#WhiteNoise',
    ],
  },
  home_fireplace: {
    defaultLabelAr: 'مدفأة منزلية',
    defaultLabelEn: 'Home Fireplace',
    tagsAr: [
      'مدفأة منزلية', 'دفء المنزل', 'صوت حطب المدفأة', 'مدفأة مريحة',
      'أصوات نار دافئة', 'أجواء الشتاء', 'مدفأة كلاسيكية للنوم', 'نار هادئة للاسترخاء',
    ],
    tagsEn: [
      'home fireplace', 'cozy fireplace', 'crackling fire sounds', 'indoor fireplace',
      'fireplace for sleeping', 'warm fire ambiance', 'fire crackling', 'winter fireplace',
    ],
    hashtagsAr: [
      '#مدفأة_منزلية', '#دفء_الشتاء', '#صوت_الحطب',
      '#أصوات_للنوم', '#استرخاء', '#نوم_عميق', '#أجواء_دافئة', '#هدوء',
    ],
    hashtagsEn: [
      '#HomeFireplace', '#CozyFireplace', '#FireplaceSounds',
      '#SleepSounds', '#RelaxingAmbiance', '#DeepSleep', '#CalmAmbiance', '#WarmVibes',
    ],
  },
  campfire: {
    defaultLabelAr: 'نار مخيم بالخارج',
    defaultLabelEn: 'Outdoor Campfire',
    tagsAr: [
      'نار مخيم', 'مخيم في الغابة', 'أصوات نار المخيم', 'لهيب النار في الهواء الطلق',
      'نار الحطب بالليل', 'أجواء التخييم', 'أصوات الطبيعة بالليل', 'نار هادئة',
    ],
    tagsEn: [
      'campfire', 'campfire sounds', 'outdoor bonfire', 'crackling campfire',
      'night campfire', 'camping sounds', 'bonfire ambiance', 'night outdoor fire',
    ],
    hashtagsAr: [
      '#نار_مخيم', '#أصوات_التخييم', '#نار_الحطب',
      '#أصوات_الطبيعة', '#نوم_عميق', '#استرخاء', '#هدوء_الليل', '#أصوات_للنوم',
    ],
    hashtagsEn: [
      '#CampfireSounds', '#OutdoorBonfire', '#CracklingCampfire',
      '#SleepSounds', '#NatureSounds', '#DeepSleep', '#Relaxation', '#NightAmbiance',
    ],
  },
  rain: {
    defaultLabelAr: 'مطر على نافذة',
    defaultLabelEn: 'Rain on Window',
    tagsAr: [
      'صوت المطر', 'مطر على النافذة', 'أصوات المطر للنوم', 'مطر غزير',
      'أمطار هادئة', 'صوت المطر للدراسة', 'أجواء ماطرة', 'مطر مستمر',
    ],
    tagsEn: [
      'rain sounds', 'rain on window', 'heavy rain', 'rain for sleep',
      'gentle rain', 'rain sound for studying', 'peaceful rain', 'rain ambiance',
    ],
    hashtagsAr: [
      '#صوت_المطر', '#مطر_على_النافذة', '#مطر_للنوم',
      '#أصوات_المطر', '#استرخاء', '#نوم_عميق', '#أصوات_للدراسة', '#هدوء',
    ],
    hashtagsEn: [
      '#RainSounds', '#RainOnWindow', '#RainForSleep',
      '#RelaxingRain', '#SleepSounds', '#DeepSleep', '#StudySounds', '#WhiteNoise',
    ],
  },
  rainy_forest: {
    defaultLabelAr: 'غابة ماطرة',
    defaultLabelEn: 'Rainy Forest',
    tagsAr: [
      'مطر في الغابة', 'أصوات الغابة الماطرة', 'مطر وأشجار', 'طبيعة ماطرة',
      'أصوات الطبيعة للنوم', 'أمطار استوائية', 'غابة هادئة', 'خرير الماء والمطر',
    ],
    tagsEn: [
      'rain in forest', 'rainy forest sounds', 'nature rain', 'forest rain for sleep',
      'woodland rain', 'peaceful forest rain', 'rain and nature', 'rainy woods',
    ],
    hashtagsAr: [
      '#مطر_الغابة', '#أصوات_الطبيعة', '#مطر_وأشجار',
      '#أصوات_المطر', '#نوم_عميق', '#استرخاء_الطبيعة', '#أصوات_للنوم', '#هدوء',
    ],
    hashtagsEn: [
      '#RainyForest', '#ForestRain', '#NatureSounds',
      '#RainSounds', '#DeepSleep', '#SleepSounds', '#NatureAmbiance', '#Relaxation',
    ],
  },
  ocean: {
    defaultLabelAr: 'بحر ليلي هادئ',
    defaultLabelEn: 'Calm Ocean Waves',
    tagsAr: [
      'صوت البحر', 'أمواج البحر', 'بحر ليلي', 'أمواج هادئة للنوم',
      'صوت المحيط', 'أصوات الشاطئ للاسترخاء', 'أمواج البحر الهادئة', 'طبيعة بحرية',
    ],
    tagsEn: [
      'ocean waves', 'sea sounds', 'calm ocean waves', 'ocean for sleep',
      'night sea', 'beach ambiance', 'relaxing ocean sounds', 'crashing waves',
    ],
    hashtagsAr: [
      '#صوت_البحر', '#أمواج_البحر', '#بحر_ليلي',
      '#أصوات_المحيط', '#نوم_عميق', '#استرخاء', '#أصوات_للنوم', '#أمواج_هادئة',
    ],
    hashtagsEn: [
      '#OceanWaves', '#SeaSounds', '#OceanAmbiance',
      '#SleepSounds', '#DeepSleep', '#RelaxingSounds', '#CalmWaves', '#NatureAmbiance',
    ],
  },
  forest_stream: {
    defaultLabelAr: 'جدول بالغابة',
    defaultLabelEn: 'Forest Stream',
    tagsAr: [
      'جدول ماء', 'صوت جريان الماء', 'نهر في الغابة', 'خرير الماء',
      'جدول بالغابة', 'أصوات مياه الغابة', 'مياه متدفقة للاسترخاء', 'طبيعة هادئة',
    ],
    tagsEn: [
      'forest stream', 'creek water sound', 'river flowing sounds', 'gentle stream',
      'water stream for sleeping', 'peaceful creek', 'flowing water ambiance', 'brook sounds',
    ],
    hashtagsAr: [
      '#خرير_الماء', '#جدول_الغابة', '#أصوات_النهر',
      '#أصوات_الطبيعة', '#نوم_عميق', '#استرخاء', '#أصوات_للنوم', '#مياه_جارية',
    ],
    hashtagsEn: [
      '#ForestStream', '#RiverSounds', '#FlowingWater',
      '#NatureSounds', '#SleepSounds', '#DeepSleep', '#Relaxation', '#PeacefulCreek',
    ],
  },
  candle: {
    defaultLabelAr: 'شمعة بغرفة مظلمة',
    defaultLabelEn: 'Candle in Dark Room',
    tagsAr: [
      'ضوء الشموع', 'شمعة هادئة', 'أجواء الشموع', 'شمعة للاسترخاء',
      'غرفة مظلمة وشمعة', 'تأمل على ضوء الشمعة', 'لهيب الشمعة', 'أجواء مهدئة',
    ],
    tagsEn: [
      'candle ambiance', 'flickering candle', 'candlelight glow', 'candle for relaxation',
      'calm candle flame', 'dark room candle', 'meditation candle', 'candle flame',
    ],
    hashtagsAr: [
      '#ضوء_الشموع', '#شمعة_للتأمل', '#أجواء_هادئة',
      '#استرخاء', '#نوم_عميق', '#أصوات_للنوم', '#هدوء_البال', '#تأمل',
    ],
    hashtagsEn: [
      '#Candlelight', '#CandleAmbiance', '#MeditationSounds',
      '#SleepSounds', '#Relaxation', '#DeepSleep', '#CalmVibes', '#PeacefulAmbiance',
    ],
  },
  ramadan_night: {
    defaultLabelAr: 'ليالي رمضان',
    defaultLabelEn: 'Ramadan Nights',
    tagsAr: [
      'ليالي رمضان', 'فانوس رمضان', 'هلال رمضان', 'أجواء رمضانية',
      'سحور هادئ', 'ليل هادئ', 'أصوات للنوم', 'استرخاء ليلي',
    ],
    tagsEn: [
      'ramadan nights', 'ramadan lantern', 'crescent moon', 'peaceful night',
      'calm night sounds', 'relaxing ambiance', 'deep sleep', 'night sky',
    ],
    hashtagsAr: [
      '#ليالي_رمضان', '#فانوس_رمضان', '#أجواء_رمضانية', '#هدوء',
      '#نوم_عميق', '#سحور_هادئ', '#استرخاء', '#أصوات_للنوم',
    ],
    hashtagsEn: [
      '#RamadanNights', '#RamadanAmbience', '#CrescentMoon', '#SleepSounds',
      '#Relaxation', '#DeepSleep', '#NightAmbiance', '#Calm',
    ],
  },
  desert_night: {
    defaultLabelAr: 'ليل الصحراء والنجوم',
    defaultLabelEn: 'Desert night under the stars',
    tagsAr: [
      'ليل الصحراء', 'نجوم الصحراء', 'صحراء بالليل', 'سماء مرصعة بالنجوم',
      'هدوء الصحراء', 'أصوات الرياح', 'كثبان رملية', 'استرخاء في الصحراء',
    ],
    tagsEn: [
      'desert night', 'desert stars', 'starry desert', 'desert wind sounds',
      'sand dunes night', 'milky way desert', 'calm desert', 'night ambiance',
    ],
    hashtagsAr: [
      '#ليل_الصحراء', '#نجوم_الصحراء', '#صحراء_بالليل', '#أصوات_الرياح',
      '#أصوات_للنوم', '#نوم_عميق', '#استرخاء', '#هدوء',
    ],
    hashtagsEn: [
      '#DesertNight', '#DesertStars', '#StarryNight', '#DesertWind',
      '#SleepSounds', '#DeepSleep', '#Relaxation', '#Calm',
    ],
  },
  tent_rain: {
    defaultLabelAr: 'مطر على خيمة',
    defaultLabelEn: 'Rain on a tent',
    tagsAr: [
      'مطر على خيمة', 'صوت المطر', 'مطر ورياح', 'تخييم في المطر',
      'أصوات المطر للنوم', 'مطر هادئ', 'أجواء التخييم', 'خرير المطر',
    ],
    tagsEn: [
      'rain on tent', 'tent rain sounds', 'rain and wind', 'camping in the rain',
      'cozy tent rain', 'gentle rain', 'rain sounds for sleep', 'canvas tent rain',
    ],
    hashtagsAr: [
      '#مطر_على_خيمة', '#صوت_المطر', '#تخييم_في_المطر', '#أجواء_التخييم',
      '#أصوات_للنوم', '#نوم_عميق', '#استرخاء', '#هدوء',
    ],
    hashtagsEn: [
      '#TentRain', '#RainOnTent', '#RainSounds', '#CampingRain',
      '#SleepSounds', '#DeepSleep', '#Relaxation', '#Calm',
    ],
  },
  oasis_night: {
    defaultLabelAr: 'واحة ونخيل بالليل',
    defaultLabelEn: 'Desert oasis palms at night',
    tagsAr: [
      'واحة الصحراء', 'نخيل بالليل', 'خرير ماء الواحة', 'أصوات الواحة',
      'هدوء الواحة', 'رياح ونخيل', 'طبيعة صحراوية', 'استرخاء ليلي',
    ],
    tagsEn: [
      'desert oasis', 'oasis at night', 'palm trees night', 'water stream sounds',
      'gentle wind and water', 'peaceful oasis', 'calm night nature', 'oasis ambiance',
    ],
    hashtagsAr: [
      '#واحة', '#نخيل', '#واحة_صحراوية', '#خرير_الماء',
      '#أصوات_للنوم', '#نوم_عميق', '#استرخاء', '#هدوء',
    ],
    hashtagsEn: [
      '#Oasis', '#PalmTrees', '#DesertOasis', '#WaterSounds',
      '#SleepSounds', '#DeepSleep', '#Relaxation', '#Calm',
    ],
  },
  damascus_rain: {
    defaultLabelAr: 'حارة شامية قديمة بالمطر',
    defaultLabelEn: 'Old Damascus courtyard in the rain',
    tagsAr: [
      'حارة شامية', 'دمشق القديمة', 'مطر في دمشق', 'بيت شامي قديم',
      'نافورة ماء بالمطر', 'أصوات المطر والشام', 'حوش شامي', 'مطر على الحجر',
    ],
    tagsEn: [
      'old damascus courtyard', 'damascus rain', 'traditional courtyard rain', 'fountain water sounds',
      'rain on stone', 'old courtyard ambiance', 'peaceful rain sounds', 'damascus alley',
    ],
    hashtagsAr: [
      '#دمشق_القديمة', '#حارة_شامية', '#بيت_شامي', '#نافورة',
      '#أصوات_للنوم', '#نوم_عميق', '#استرخاء', '#هدوء',
    ],
    hashtagsEn: [
      '#OldDamascus', '#CourtyardRain', '#TraditionalHouse', '#FountainSounds',
      '#SleepSounds', '#DeepSleep', '#Relaxation', '#Calm',
    ],
  },
  brown_noise: {
    defaultLabelAr: 'ضوضاء بنية للنوم العميق',
    defaultLabelEn: 'Brown Noise for Deep Sleep',
    tagsAr: [
      'ضوضاء بنية', 'صوت الضوضاء البنية', 'ضوضاء بنية للنوم', 'ضوضاء بنية 10 ساعات',
      'ضوضاء بنية للنوم العميق', 'أصوات للنوم بدون موسيقى', 'أصوات بنية', 'تهدئة وتنويم',
    ],
    tagsEn: [
      'brown noise', 'brown noise for sleep', 'brown noise 10 hours', 'deep sleep brown noise',
      'brown noise for sleeping', 'pure brown noise', 'brown noise no music', 'sleep noise',
    ],
    hashtagsAr: [
      '#ضوضاء_بنية', '#ضوضاء_بنية_للنوم', '#نوم_عميق',
      '#أصوات_للنوم', '#استرخاء', '#بدون_كلام', '#هدوء',
    ],
    hashtagsEn: [
      '#BrownNoise', '#BrownNoiseForSleep', '#DeepSleep',
      '#SleepSounds', '#Relaxation', '#NoMusic', '#WhiteNoise',
    ],
  },
  deep_brown_noise: {
    defaultLabelAr: 'ضوضاء بنية ثقيلة',
    defaultLabelEn: 'Weighted Brown Noise for Deep Sleep',
    tagsAr: [
      'ضوضاء بنية ثقيلة', 'ضوضاء بنية عميقة', 'ضوضاء بنية', 'ضوضاء بنية للنوم',
      'ضوضاء بنية 10 ساعات', 'نوم عميق', 'أصوات للنوم بدون موسيقى', 'تهدئة وتنويم',
    ],
    tagsEn: [
      'weighted brown noise', 'deep brown noise', 'heavy brown noise', 'brown noise for sleep',
      'brown noise 10 hours', 'dark brown noise', 'low brown noise', 'sleep noise',
    ],
    hashtagsAr: [
      '#ضوضاء_بنية_ثقيلة', '#ضوضاء_بنية', '#نوم_عميق',
      '#أصوات_للنوم', '#استرخاء', '#بدون_كلام', '#هدوء',
    ],
    hashtagsEn: [
      '#WeightedBrownNoise', '#DeepBrownNoise', '#BrownNoise',
      '#SleepSounds', '#Relaxation', '#DeepSleep', '#NoMusic',
    ],
  },
  rain_brown_noise: {
    defaultLabelAr: 'مطر مع ضوضاء بنية',
    defaultLabelEn: 'Rain & Brown Noise for Deep Sleep',
    tagsAr: [
      'مطر مع ضوضاء بنية', 'صوت المطر والضوضاء البنية', 'مطر وضوضاء بنية', 'مطر بدون رعد',
      'أصوات للنوم بدون موسيقى', 'صوت المطر للنوم', 'نوم عميق', 'مطر شاشة سوداء',
    ],
    tagsEn: [
      'rain and brown noise', 'rain with brown noise', 'brown noise rain', 'rain sounds for sleeping',
      'brown noise for sleep', 'rain black screen', 'rain no thunder', 'sleep sounds',
    ],
    hashtagsAr: [
      '#مطر_وضوضاء_بنية', '#صوت_المطر', '#ضوضاء_بنية',
      '#نوم_عميق', '#أصوات_للنوم', '#مطر_للنوم', '#استرخاء', '#بدون_موسيقى',
    ],
    hashtagsEn: [
      '#RainAndBrownNoise', '#BrownNoiseRain', '#RainSounds',
      '#SleepSounds', '#Relaxation', '#DeepSleep', '#NoMusic',
    ],
  },
  white_noise: {
    defaultLabelAr: 'ضوضاء بيضاء للنوم والتركيز',
    defaultLabelEn: 'White Noise for Sleep and Focus',
    tagsAr: [
      'ضوضاء بيضاء', 'ضوضاء بيضاء 10 ساعات', 'صوت الضوضاء البيضاء', 'ضوضاء بيضاء للنوم',
      'ضوضاء بيضاء للدراسة والتركيز', 'ضوضاء بيضاء للنوم السريع', 'أصوات للنوم', 'صوت نقي بدون موسيقى',
    ],
    tagsEn: [
      'white noise', 'white noise 10 hours', 'white noise for sleep', 'white noise for studying',
      'white noise for focus', 'pure white noise', 'white noise no music', 'sleep white noise',
    ],
    hashtagsAr: [
      '#ضوضاء_بيضاء', '#ضوضاء_بيضاء_10_ساعات', '#نوم_عميق',
      '#أصوات_للنوم', '#تركيز_ودراسة', '#استرخاء', '#هدوء',
    ],
    hashtagsEn: [
      '#WhiteNoise', '#WhiteNoise10Hours', '#WhiteNoiseForSleep',
      '#SleepSounds', '#FocusSounds', '#DeepSleep', '#StudySounds',
    ],
  },
  pink_noise: {
    defaultLabelAr: 'ضوضاء وردية للنوم',
    defaultLabelEn: 'Pink Noise for Sleep',
    tagsAr: [
      'ضوضاء وردية', 'ضوضاء وردية للنوم', 'صوت الضوضاء الوردية', 'ضوضاء وردية للاسترخاء',
      'ضوضاء وردية للدراسة', 'أصوات للنوم بدون موسيقى', 'نوم عميق ضوضاء وردية', 'استرخاء ونوم',
    ],
    tagsEn: [
      'pink noise', 'pink noise for sleep', 'pink noise for studying', 'pink noise relaxation',
      'deep sleep pink noise', 'pure pink noise', 'pink noise no music', 'sleep sounds',
    ],
    hashtagsAr: [
      '#ضوضاء_وردية', '#ضوضاء_وردية_للنوم', '#نوم_عميق',
      '#أصوات_للنوم', '#استرخاء', '#هدوء', '#أصوات_للدراسة',
    ],
    hashtagsEn: [
      '#PinkNoise', '#PinkNoiseForSleep', '#DeepSleep',
      '#SleepSounds', '#Relaxation', '#StudySounds', '#NoMusic',
    ],
  },
  baby_sleep: {
    defaultLabelAr: 'نوم الأطفال بدون موسيقى',
    defaultLabelEn: 'Baby Sleep Sounds, No Music',
    tagsAr: [
      'نوم الأطفال', 'نوم الرضيع', 'تهدئة الطفل', 'أصوات لنوم الأطفال',
      'ضوضاء بيضاء للأطفال', 'نبض قلب للأطفال', 'نوم سريع للرضيع', 'تهدئة الرضيع للنوم',
    ],
    tagsEn: [
      'baby sleep sounds', 'baby sleep white noise', 'baby sleep', 'heartbeat for baby',
      'calm baby to sleep', 'soothing baby sounds', 'infant sleep sounds', 'fall asleep baby',
    ],
    hashtagsAr: [
      '#نوم_الأطفال', '#نوم_الرضيع', '#تهدئة_الطفل',
      '#أصوات_للنوم', '#نوم_هادئ', '#بدون_موسيقى', '#أطفال',
    ],
    hashtagsEn: [
      '#BabySleep', '#BabySleepSounds', '#BabyWhiteNoise',
      '#InfantSleep', '#SoothingBaby', '#DeepSleep', '#HeartbeatForBaby',
    ],
  },
  cozy_window_rain: {
    defaultLabelAr: 'شباك ماطر بغرفة دافئة',
    defaultLabelEn: 'Rainy window in a cozy room',
    tagsAr: [
      'مطر على الشباك', 'صوت المطر', 'أجواء دافئة', 'مطر وغرفة دافئة',
      'صوت المطر للنوم', 'شباك ماطر', 'مطر بالليل', 'استرخاء مع المطر',
    ],
    tagsEn: [
      'cozy rain', 'rainy window ambience', 'rain sounds for sleeping', 'rain on window',
      'cozy room rain', 'warm room rain', 'relaxing rain', 'rain ambiance',
    ],
    hashtagsAr: [
      '#مطر_على_الشباك', '#أجواء_دافئة', '#صوت_المطر',
      '#مطر_للنوم', '#استرخاء', '#نوم_عميق', '#أجواء_مريحة', '#هدوء',
    ],
    hashtagsEn: [
      '#CozyRain', '#RainyWindow', '#RainAmbience',
      '#SleepSounds', '#Relaxation', '#DeepSleep', '#CozyRoom', '#Calm',
    ],
  },
  heavy_rain_roof: {
    defaultLabelAr: 'مطر غزير على السقف',
    defaultLabelEn: 'Heavy Rain on Roof',
    tagsAr: [
      'مطر غزير', 'مطر على السقف', 'صوت المطر الغزير', 'مطر على سقف حديدي',
      'أمطار غزيرة للنوم', 'صوت المطر للنوم العميق', 'استرخاء مع المطر', 'مطر الشتاء',
    ],
    tagsEn: [
      'heavy rain on roof', 'rain on tin roof', 'heavy rain sounds', 'rain on roof for sleeping',
      'loud rain sounds', 'rain on roof', 'rain for deep sleep', 'cozy rain on roof',
    ],
    hashtagsAr: [
      '#مطر_غزير', '#مطر_على_السقف', '#صوت_المطر',
      '#نوم_عميق', '#استرخاء', '#أصوات_للنوم', '#هدوء',
    ],
    hashtagsEn: [
      '#HeavyRain', '#RainOnRoof', '#RainSounds',
      '#DeepSleep', '#SleepSounds', '#Relaxation', '#RainForSleep',
    ],
  },
  rain_in_car: {
    defaultLabelAr: 'مطر داخل السيارة',
    defaultLabelEn: 'Rain Inside Car',
    tagsAr: [
      'مطر داخل السيارة', 'صوت المطر في السيارة', 'مطر على زجاج السيارة', 'نوم في السيارة مع المطر',
      'أصوات مطر هادئة', 'أجواء ماطرة بالسيارة', 'صوت المطر للنوم', 'استرخاء ليلي',
    ],
    tagsEn: [
      'rain inside car', 'rain on car roof', 'rain on windshield', 'sleep in car rain',
      'car rain sounds', 'cozy rain in car', 'relaxing rain', 'rain for sleep',
    ],
    hashtagsAr: [
      '#مطر_في_السيارة', '#صوت_المطر', '#مطر_على_الزجاج',
      '#نوم_عميق', '#استرخاء', '#أصوات_للنوم', '#أجواء_ماطرة',
    ],
    hashtagsEn: [
      '#RainInCar', '#RainOnWindshield', '#RainSounds',
      '#SleepSounds', '#DeepSleep', '#RelaxingRain', '#CozyVibes',
    ],
  },
  waterfall_sleep: {
    defaultLabelAr: 'شلال طبيعي للنوم',
    defaultLabelEn: 'Waterfall for Sleep',
    tagsAr: [
      'صوت الشلال', 'شلال هادئ', 'خرير الماء', 'شلال للنوم',
      'أصوات الطبيعة للنوم', 'تدفق الماء', 'شلال طبيعي', 'استرخاء وراحة',
    ],
    tagsEn: [
      'waterfall sounds', 'waterfall for sleep', 'calm waterfall', 'nature water sounds',
      'rushing water sound', 'waterfall white noise', 'deep sleep waterfall', 'flowing water',
    ],
    hashtagsAr: [
      '#صوت_الشلال', '#شلال_للنوم', '#خرير_الماء',
      '#أصوات_الطبيعة', '#نوم_عميق', '#استرخاء', '#أصوات_للنوم',
    ],
    hashtagsEn: [
      '#WaterfallSounds', '#WaterfallForSleep', '#NatureSounds',
      '#SleepSounds', '#DeepSleep', '#Relaxation', '#CalmWater',
    ],
  },
  river_sleep: {
    defaultLabelAr: 'نهر هادئ للنوم',
    defaultLabelEn: 'Peaceful River for Sleep',
    tagsAr: [
      'صوت النهر', 'جريان النهر', 'خرير ماء النهر', 'نهر هادئ للنوم',
      'أصوات النهر للاسترخاء', 'مياه جارية', 'طبيعة هادئة', 'أصوات الطبيعة',
    ],
    tagsEn: [
      'river sounds', 'peaceful river', 'river flowing sound', 'river for sleep',
      'gentle river stream', 'nature river sounds', 'calm flowing water', 'sleep river sounds',
    ],
    hashtagsAr: [
      '#صوت_النهر', '#خرير_الماء', '#نهر_هادئ',
      '#أصوات_الطبيعة', '#نوم_عميق', '#استرخاء', '#أصوات_للنوم',
    ],
    hashtagsEn: [
      '#RiverSounds', '#FlowingRiver', '#PeacefulRiver',
      '#NatureSounds', '#SleepSounds', '#DeepSleep', '#Relaxation',
    ],
  },
  blizzard_cabin: {
    defaultLabelAr: 'عاصفة ثلجية وكوخ دافئ',
    defaultLabelEn: 'Blizzard Outside Cozy Cabin',
    tagsAr: [
      'عاصفة ثلجية', 'كوخ دافئ', 'صوت عاصفة الثلج', 'رياح الشتاء',
      'مدفأة في كوخ', 'عاصفة ثلجية للنوم', 'أجواء الشتاء الدافئة', 'صوت الرياح والثلج',
    ],
    tagsEn: [
      'blizzard sound', 'cozy cabin blizzard', 'snowstorm sounds', 'winter blizzard wind',
      'cabin fireplace blizzard', 'howling wind blizzard', 'blizzard for sleep', 'cozy winter cabin',
    ],
    hashtagsAr: [
      '#عاصفة_ثلجية', '#كوخ_دافئ', '#رياح_الشتاء',
      '#أصوات_الشتاء', '#نوم_عميق', '#استرخاء', '#أصوات_للنوم', '#دفء',
    ],
    hashtagsEn: [
      '#BlizzardSounds', '#CozyCabin', '#Snowstorm',
      '#WinterAmbiance', '#SleepSounds', '#DeepSleep', '#Relaxation', '#WinterWind',
    ],
  },
  summer_night_crickets: {
    defaultLabelAr: 'صراصير ليل صيفي',
    defaultLabelEn: 'Summer Night Crickets',
    tagsAr: [
      'صراصير الليل', 'صوت صراصير الليل', 'ليل صيفي', 'أصوات الحشرات الليلية',
      'صوت الليل الهادئ', 'أصوات الطبيعة بالليل', 'هدوء ليل الصيف', 'أصوات للنوم',
    ],
    tagsEn: [
      'crickets night sounds', 'summer night crickets', 'night insects sounds', 'crickets for sleeping',
      'calm summer night', 'night ambience crickets', 'crickets sound effect', 'sleep with crickets',
    ],
    hashtagsAr: [
      '#صراصير_الليل', '#ليل_صيفي', '#أصوات_الليل',
      '#أصوات_الطبيعة', '#نوم_عميق', '#استرخاء', '#أصوات_للنوم',
    ],
    hashtagsEn: [
      '#CricketsSounds', '#SummerNight', '#NightAmbience',
      '#NatureSounds', '#SleepSounds', '#DeepSleep', '#Relaxation',
    ],
  },
  washing_machine: {
    defaultLabelAr: 'صوت غسالة لنوم الأطفال',
    defaultLabelEn: 'Washing Machine Sound for Baby Sleep',
    tagsAr: [
      'صوت الغسالة', 'غسالة لنوم الأطفال', 'ضوضاء بيضاء غسالة', 'تهدئة الطفل صوت الغسالة',
      'نوم الرضيع', 'أصوات لتنويم الأطفال', 'صوت رتيب للنوم', 'غسالة ملابس للنوم',
    ],
    tagsEn: [
      'washing machine sound', 'washing machine for baby sleep', 'washing machine white noise', 'calm baby washing machine',
      'baby sleep sounds', 'soothing baby white noise', 'washing machine spin sound', 'sleep sounds for infants',
    ],
    hashtagsAr: [
      '#صوت_الغسالة', '#نوم_الأطفال', '#تهدئة_الطفل',
      '#ضوضاء_بيضاء', '#أصوات_للنوم', '#نوم_هادئ', '#بدون_موسيقى',
    ],
    hashtagsEn: [
      '#WashingMachineSound', '#BabySleep', '#BabyWhiteNoise',
      '#SoothingSounds', '#InfantSleep', '#SleepSounds', '#WhiteNoise',
    ],
  },
  dryer_sound: {
    defaultLabelAr: 'صوت مجفف الملابس لنوم الأطفال',
    defaultLabelEn: 'Clothes Dryer Sound for Baby Sleep',
    tagsAr: [
      'صوت مجفف الملابس', 'مجفف ملابس للنوم', 'صوت النشافة', 'ضوضاء بيضاء مجفف',
      'تهدئة الطفل', 'أصوات لنوم الأطفال', 'نشافة ملابس للرضيع', 'صوت رتيب ومهدئ',
    ],
    tagsEn: [
      'clothes dryer sound', 'dryer white noise', 'dryer sound for baby sleep', 'tumble dryer sound',
      'soothing dryer sound', 'baby sleep white noise', 'dryer noise for sleep', 'calm crying baby',
    ],
    hashtagsAr: [
      '#مجفف_الملابس', '#صوت_النشافة', '#نوم_الأطفال',
      '#تهدئة_الطفل', '#ضوضاء_بيضاء', '#أصوات_للنوم', '#بدون_موسيقى',
    ],
    hashtagsEn: [
      '#ClothesDryerSound', '#DryerWhiteNoise', '#BabySleep',
      '#SoothingBaby', '#WhiteNoise', '#InfantSleep', '#SleepSounds',
    ],
  },
  shower_sound: {
    defaultLabelAr: 'صوت دش الاستحمام للنوم',
    defaultLabelEn: 'Shower Sound for Sleeping',
    tagsAr: [
      'صوت الدش', 'صوت ماء الدش', 'دش الاستحمام للنوم', 'جريان ماء الدش',
      'ضوضاء بيضاء دش', 'خرير ماء للاسترخاء', 'صوت رذاذ الماء', 'أصوات للنوم والراحة',
    ],
    tagsEn: [
      'shower sound', 'running shower water', 'shower sound for sleep', 'shower white noise',
      'water spray sound', 'relaxing shower ambience', 'shower water running', 'sleep sounds shower',
    ],
    hashtagsAr: [
      '#صوت_الدش', '#ماء_الدش', '#خرير_الماء',
      '#ضوضاء_بيضاء', '#أصوات_للنوم', '#نوم_عميق', '#استرخاء',
    ],
    hashtagsEn: [
      '#ShowerSound', '#RunningWater', '#ShowerWhiteNoise',
      '#SleepSounds', '#DeepSleep', '#Relaxation', '#CalmWater',
    ],
  },
  green_noise: {
    defaultLabelAr: 'ضوضاء خضراء للنوم الهادئ',
    defaultLabelEn: 'Green Noise for Calm Sleep',
    tagsAr: [
      'ضوضاء خضراء', 'صوت الضوضاء الخضراء', 'ضوضاء خضراء للنوم', 'ضوضاء خضراء للاسترخاء',
      'أصوات للنوم بدون موسيقى', 'نوم هادئ ضوضاء خضراء', 'استرخاء ونوم', 'أصوات طبيعية مهدئة',
    ],
    tagsEn: [
      'green noise', 'green noise for sleep', 'green noise for relaxation', 'calm sleep green noise',
      'pure green noise', 'green noise no music', 'sleep sounds', 'relaxing green noise',
    ],
    hashtagsAr: [
      '#ضوضاء_خضراء', '#نوم_هادئ', '#أصوات_للنوم',
      '#استرخاء', '#نوم_عميق', '#هدوء', '#أصوات_للدراسة',
    ],
    hashtagsEn: [
      '#GreenNoise', '#GreenNoiseForSleep', '#DeepSleep',
      '#SleepSounds', '#Relaxation', '#NoMusic', '#CalmSleep',
    ],
  },
  fan_noise: {
    defaultLabelAr: 'صوت مروحة للنوم',
    defaultLabelEn: 'Fan Noise for Sleeping',
    tagsAr: [
      'صوت مروحة', 'صوت المروحة للنوم', 'مروحة للنوم العميق', 'ضوضاء مروحة',
      'صوت مروحة مستمر', 'أصوات للنوم', 'مروحة بدون كلام', 'تهدئة وتنويم',
    ],
    tagsEn: [
      'fan noise', 'fan sound for sleeping', 'box fan sound', 'fan noise for deep sleep',
      'sleep fan', 'constant fan noise', 'white noise fan', 'relaxing fan sounds',
    ],
    hashtagsAr: [
      '#صوت_مروحة', '#مروحة_للنوم', '#نوم_عميق',
      '#أصوات_للنوم', '#استرخاء', '#هدوء', '#ضوضاء_بيضاء',
    ],
    hashtagsEn: [
      '#FanNoise', '#FanSound', '#FanForSleep',
      '#SleepSounds', '#DeepSleep', '#Relaxation', '#WhiteNoise',
    ],
  },
  ac_noise: {
    defaultLabelAr: 'صوت مكيّف للنوم',
    defaultLabelEn: 'Air Conditioner White Noise for Sleep',
    tagsAr: [
      'صوت مكيف', 'صوت المكيف للنوم', 'مكيف للنوم العميق', 'ضوضاء مكيف',
      'صوت مكيف هواء', 'أصوات للنوم', 'مكيف شاشة سوداء', 'تهدئة وتنويم',
    ],
    tagsEn: [
      'air conditioner white noise', 'ac sound for sleeping', 'air conditioner sound', 'ac white noise 10 hours',
      'air conditioner noise', 'sleep sounds', 'white noise for sleep', 'fan and ac noise',
    ],
    hashtagsAr: [
      '#صوت_مكيف', '#مكيف_للنوم', '#نوم_عميق',
      '#أصوات_للنوم', '#استرخاء', '#هدوء', '#ضوضاء_بيضاء',
    ],
    hashtagsEn: [
      '#AirConditioner', '#ACNoise', '#WhiteNoise',
      '#SleepSounds', '#DeepSleep', '#Relaxation', '#NoMusic',
    ],
  },
  heater_fan: {
    defaultLabelAr: 'صوت دفاية بمروحة للنوم',
    defaultLabelEn: 'Heater Fan White Noise for Sleep',
    tagsAr: [
      'صوت دفاية بمروحة', 'صوت الدفاية للنوم', 'دفاية للنوم العميق', 'ضوضاء دفاية',
      'صوت دفاية مروحة', 'أصوات للنوم', 'دفاية شتاء للنوم', 'دفء واسترخاء',
    ],
    tagsEn: [
      'heater fan sound', 'heater white noise', 'heater fan for sleeping', 'space heater sound',
      'warm fan noise', 'sleep sounds', 'white noise for sleep', 'cozy heater sound',
    ],
    hashtagsAr: [
      '#صوت_دفاية', '#دفاية_للنوم', '#نوم_عميق',
      '#أصوات_للنوم', '#استرخاء', '#هدوء', '#دفء',
    ],
    hashtagsEn: [
      '#HeaterFan', '#HeaterWhiteNoise', '#SpaceHeater',
      '#SleepSounds', '#DeepSleep', '#Relaxation', '#CozySounds',
    ],
  },
  airplane_cabin: {
    defaultLabelAr: 'هدير الطائرة للنوم',
    defaultLabelEn: 'Airplane Cabin White Noise',
    tagsAr: [
      'صوت الطائرة', 'هدير الطائرة', 'أصوات الطائرة للنوم', 'ضوضاء كابينة الطائرة',
      'صوت محرك الطائرة', 'أصوات للنوم العميق', 'سفر واسترخاء', 'ضوضاء بيضاء طائرة',
    ],
    tagsEn: [
      'airplane cabin', 'airplane white noise', 'airplane cabin sound', 'airplane sound for sleep',
      'jet engine sleep sounds', 'flight cabin noise', 'deep sleep airplane', 'airplane ambience',
    ],
    hashtagsAr: [
      '#صوت_الطائرة', '#هدير_الطائرة', '#ضوضاء_بيضاء',
      '#أصوات_للنوم', '#نوم_عميق', '#استرخاء', '#هدوء',
    ],
    hashtagsEn: [
      '#AirplaneCabin', '#AirplaneWhiteNoise', '#SleepSounds',
      '#DeepSleep', '#AirplaneSound', '#WhiteNoise', '#Relaxation',
    ],
  },
  thunderstorm: {
    defaultLabelAr: 'مطر ورعد للنوم',
    defaultLabelEn: 'Thunderstorm and Rain for Sleep',
    tagsAr: [
      'مطر ورعد', 'صوت الرعد والمطر', 'عاصفة رعدية للنوم', 'مطر غزير ورعد',
      'رعد هادئ', 'أصوات عاصفة ماطرة', 'نوم عميق مع المطر', 'أجواء عاصفة',
    ],
    tagsEn: [
      'thunderstorm sounds', 'thunderstorm and rain', 'rain and thunder for sleep', 'thunder sounds',
      'storm sounds for sleeping', 'heavy rain and thunder', 'relaxing thunderstorm', 'sleep with rain and thunder',
    ],
    hashtagsAr: [
      '#مطر_ورعد', '#عاصفة_رعدية', '#صوت_المطر',
      '#أصوات_للنوم', '#نوم_عميق', '#استرخاء', '#هدوء',
    ],
    hashtagsEn: [
      '#Thunderstorm', '#RainAndThunder', '#ThunderSounds',
      '#SleepSounds', '#DeepSleep', '#StormAmbience', '#RainForSleep',
    ],
  },
  womb_baby: {
    defaultLabelAr: 'أصوات رحم الأم لنوم الرضيع',
    defaultLabelEn: 'Womb Sounds for Baby Sleep',
    tagsAr: [
      'أصوات الرحم', 'صوت رحم الأم', 'نوم الرضيع', 'تهدئة الطفل',
      'نبضات القلب للطفل', 'أصوات لتنويم الأطفال', 'ضوضاء بيضاء للرضع', 'نوم هادئ للطفل',
    ],
    tagsEn: [
      'womb sounds', 'womb sounds for baby sleep', 'mother heartbeat', 'baby sleep sounds',
      'soothing womb sounds', 'infant sleep womb', 'calm crying baby', 'heartbeat for baby',
    ],
    hashtagsAr: [
      '#أصوات_الرحم', '#نوم_الرضيع', '#تهدئة_الطفل',
      '#أصوات_للنوم', '#نبضات_القلب', '#نوم_هادئ', '#أطفال',
    ],
    hashtagsEn: [
      '#WombSounds', '#BabySleep', '#HeartbeatForBaby',
      '#SoothingBaby', '#InfantSleep', '#SleepSounds', '#WhiteNoise',
    ],
  },
  default: {
    defaultLabelAr: 'أمبيانت',
    defaultLabelEn: 'Ambient',
    tagsAr: [
      'أصوات بيئية', 'أجواء مهدئة', 'طبيعة هادئة', 'أصوات الخلفية',
      'أصوات طبيعية للاسترخاء', 'أجواء هادئة', 'هدوء واسترخاء', 'أصوات تأمل',
    ],
    tagsEn: [
      'ambient sounds', 'relaxing ambiance', 'calm background', 'peaceful atmosphere',
      'soothing ambiance', 'calm sounds', 'ambient atmosphere', 'relaxing background',
    ],
    hashtagsAr: [
      '#أصوات_بيئية', '#أصوات_للنوم', '#استرخاء',
      '#نوم_عميق', '#هدوء', '#أصوات_للدراسة', '#ضوضاء_بيضاء', '#أجواء_هادئة',
    ],
    hashtagsEn: [
      '#AmbientSounds', '#RelaxingSounds', '#SleepSounds',
      '#DeepSleep', '#Relaxation', '#StudySounds', '#WhiteNoise', '#CalmAmbiance',
    ],
  },
};

const GENERIC_TAGS_AR = [
  'أصوات للنوم', 'أصوات هادئة للنوم', 'الاسترخاء والتأمل', 'أصوات للدراسة',
  'مساعدة على النوم', 'التركيز والعمل', 'ضوضاء بيضاء', 'أصوات طبيعية',
  'تخفيف التوتر', 'نوم عميق',
];

const GENERIC_TAGS_EN = [
  'sleep sounds', 'relaxing sounds', 'sounds for sleep', 'study sounds',
  'deep sleep', 'white noise', 'focus sounds', 'stress relief',
  'meditation sounds', 'fall asleep fast',
];

const NO_MUSIC_HASHTAG_AR = '#بدون_موسيقى';
const NO_MUSIC_HASHTAG_EN = '#NoMusic';

// وسوم وكلمات مفتاحية خاصة بنسخة الدراسة والتركيز (بدون موسيقى ولا نوم)
const FOCUS_HASHTAGS_EN = ['#StudyWithMe', '#FocusSounds', '#DeepWork', '#StudyAmbience', '#NoMusic'];
const FOCUS_HASHTAGS_AR = ['#بدون_موسيقى', '#أصوات_للدراسة', '#تركيز', '#عمل_عميق', '#أجواء_الدراسة', '#مذاكرة'];

const GENERIC_TAGS_EN_FOCUS = [
  'study sounds', 'focus sounds', 'deep work', 'study ambience',
  'concentration sounds', 'sounds for studying', 'white noise for focus',
  'reading sounds', 'productivity sounds', 'work ambience',
  'background noise for studying', 'study with me', 'no music',
  'focus atmosphere', 'deep concentration',
];

const GENERIC_TAGS_AR_FOCUS = [
  'أصوات للدراسة', 'أصوات للتركيز', 'عمل عميق', 'أجواء دراسة',
  'مذاكرة', 'التركيز والعمل', 'ضوضاء بيضاء للتركيز', 'أصوات للقراءة',
  'أجواء عمل', 'خلفية صوتية للدراسة', 'زيادة الإنتاجية', 'بدون موسيقى',
];

/**
 * تنسيق مدة الفيديو باللغة العربية بشكل طبيعي (ساعات + دقائق). لا ترجع أبداً "0".
 * إذا كانت المدة ضمن دقيقتين من عدد ساعات صحيح (مثل 43140ث = 11:59:00)، تقرب للساعات (12 ساعة).
 * @param {number} seconds
 * @returns {string}
 */
function formatDurationAr(seconds) {
  const sec = Number(seconds);
  let effectiveSeconds = sec;
  if (Number.isFinite(sec) && sec > 0) {
    const roundedHours = Math.round(sec / 3600);
    if (roundedHours >= 1 && Math.abs(sec - roundedHours * 3600) <= 120) {
      effectiveSeconds = roundedHours * 3600;
    }
  }

  const totalMinutes = Math.max(1, Math.round(effectiveSeconds / 60));
  if (totalMinutes < 60) {
    if (totalMinutes === 1) return 'دقيقة واحدة';
    if (totalMinutes === 2) return 'دقيقتان';
    if (totalMinutes >= 3 && totalMinutes <= 10) return `${totalMinutes} دقائق`;
    return `${totalMinutes} دقيقة`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;

  if (mins === 0) {
    if (hours === 1) return 'ساعة واحدة';
    if (hours === 2) return 'ساعتان';
    if (hours >= 3 && hours <= 10) return `${hours} ساعات`;
    return `${hours} ساعة`;
  }

  if (mins === 30) {
    if (hours === 1) return 'ساعة ونصف';
    if (hours === 2) return 'ساعتان ونصف';
    if (hours >= 3 && hours <= 10) return `${hours} ساعات ونصف`;
    return `${hours} ساعة ونصف`;
  }

  if (mins === 15) {
    if (hours === 1) return 'ساعة وربع';
    if (hours === 2) return 'ساعتان وربع';
    if (hours >= 3 && hours <= 10) return `${hours} ساعات وربع`;
    return `${hours} ساعة وربع`;
  }

  if (mins === 20) {
    if (hours === 1) return 'ساعة وثلث';
    if (hours === 2) return 'ساعتان وثلث';
    if (hours >= 3 && hours <= 10) return `${hours} ساعات وثلث`;
    return `${hours} ساعة وثلث`;
  }

  const minsLabel = (mins >= 3 && mins <= 10) ? `${mins} دقائق` : `${mins} دقيقة`;
  if (hours === 1) return `ساعة و${minsLabel}`;
  if (hours === 2) return `ساعتان و${minsLabel}`;
  if (hours >= 3 && hours <= 10) return `${hours} ساعات و${minsLabel}`;
  return `${hours} ساعة و${minsLabel}`;
}

/**
 * تنسيق مدة الفيديو باللغة الإنجليزية بشكل طبيعي (ساعات + دقائق). لا ترجع أبداً "0".
 * إذا كانت المدة ضمن دقيقتين من عدد ساعات صحيح (مثل 43140ث = 11:59:00)، تقرب للساعات (12 Hours).
 * @param {number} seconds
 * @returns {string}
 */
function formatDurationEn(seconds) {
  const sec = Number(seconds);
  let effectiveSeconds = sec;
  if (Number.isFinite(sec) && sec > 0) {
    const roundedHours = Math.round(sec / 3600);
    if (roundedHours >= 1 && Math.abs(sec - roundedHours * 3600) <= 120) {
      effectiveSeconds = roundedHours * 3600;
    }
  }

  const totalMinutes = Math.max(1, Math.round(effectiveSeconds / 60));
  if (totalMinutes < 60) {
    return totalMinutes === 1 ? '1 Minute' : `${totalMinutes} Minutes`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;

  if (mins === 0) {
    return hours === 1 ? '1 Hour' : `${hours} Hours`;
  }

  if (mins === 30) {
    return `${hours}.5 Hours`;
  }

  const hourLabel = hours === 1 ? '1 Hour' : `${hours} Hours`;
  const minLabel = mins === 1 ? '1 Minute' : `${mins} Minutes`;
  return `${hourLabel} ${minLabel}`;
}

/**
 * بناء مصفوفة الكلمات المفتاحية وضبط العدد بين 12 و 20 بطول إجمالي <= 480 حرفاً.
 * @param {string[]} sceneTags
 * @param {string[]} genericTags
 * @returns {string[]}
 */
function buildTags(sceneTags, genericTags) {
  const seen = new Set();
  const result = [];
  for (const tag of [...(sceneTags || []), ...(genericTags || [])]) {
    const clean = String(tag || '').replace(/#/g, '').trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      result.push(clean);
    }
  }

  let trimmed = result.slice(0, 20);
  // إسقاط الكلمات من النهاية حتى لا يتجاوز الطول المدمج 480 حرفاً
  while (trimmed.length > 12 && trimmed.join(', ').length > 480) {
    trimmed.pop();
  }
  return trimmed;
}

/**
 * تنسيق الطابع الزمني بالدقائق والثواني بخانتين (mm:ss) أو الساعات والدقائق والثواني (h:mm:ss).
 * @param {number} seconds
 * @returns {string}
 */
function formatTimestamp(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

const TITLE_STOP_WORDS_EN = new Set(['and', 'or', 'of', 'on', 'in', 'the', 'a', 'for', 'with']);

/**
 * تحويل نص إنجليزي إلى Title Case:
 * كل كلمة تبدأ بحرف كبير، باستثناء كلمات الربط (and/or/of/on/in/the/a/for/with) في وسط النص.
 * @param {string} str
 * @returns {string}
 */
function toTitleCaseEn(str) {
  if (typeof str !== 'string') return '';
  const trimmed = str.trim();
  if (!trimmed) return '';

  const words = trimmed.split(/\s+/);
  return words
    .map((word, idx) => {
      const clean = word.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
      if (idx > 0 && TITLE_STOP_WORDS_EN.has(clean)) {
        return word.toLowerCase();
      }
      const match = word.match(/[a-zA-Z]/);
      if (!match) return word;
      const charIdx = match.index;
      return word.slice(0, charIdx) + word.charAt(charIdx).toUpperCase() + word.slice(charIdx + 1).toLowerCase();
    })
    .join(' ');
}

/**
 * تنظيف التسمية العربية لعنوان الفيديو:
 * تشيل من آخر التسمية أي عبارة تبدأ بـ «للنوم» أو «لنوم» أو «للاسترخاء» أو «للتركيز» أو «بدون موسيقى».
 * تقلم المسافات والشرطات الزائدة. إذا فرغت التسمية بعد التنظيف، ترجع للتسمية الأصلية.
 * @param {string} label
 * @returns {string}
 */
function titleLabelAr(label) {
  if (typeof label !== 'string') return '';
  const trimmed = label.trim();
  if (!trimmed) return '';

  const cleaned = trimmed
    .replace(/(?:^|[\s\-—–,،|]+)(?:للنوم|لنوم|لل?[إا]سترخاء|للتركيز|بدون\s+(?:الموسيقى|موسيقى)).*$/i, '')
    .trim()
    .replace(/^[\s\-—–,،|]+|[\s\-—–,،|]+$/g, '');

  return cleaned || trimmed;
}

/**
 * تنظيف التسمية الإنجليزية لعنوان الفيديو:
 * تشيل من آخر التسمية أي عبارة تبدأ بـ "for " متبوعة بـ (sleep|sleeping|deep sleep|calm sleep|baby sleep|sleep and focus)
 * أو ", no music" (غير حساسة لحالة الأحرف)، ثم تطبق Title Case.
 * إذا فرغت التسمية بعد التنظيف، ترجع للتسمية الأصلية مطبقاً عليها Title Case.
 * @param {string} label
 * @returns {string}
 */
function titleLabelEn(label) {
  if (typeof label !== 'string') return '';
  const trimmed = label.trim();
  if (!trimmed) return '';

  const cleaned = trimmed
    .replace(/(?:,\s*no\s+music|[\s\-—–]+no\s+music|(?:^|[\s,\-—–]+)\bfor\s+(?:sleep\s+and\s+focus|deep\s+sleep|calm\s+sleep|baby\s+sleep|sleeping|sleep))\b.*$/i, '')
    .trim()
    .replace(/^[\s\-—–,]+|[\s\-—–,]+$/g, '');

  const target = cleaned || trimmed;
  return toTitleCaseEn(target);
}

/**
 * ضبط طول العنوان لضمان عدم تجاوز 100 حرف مع تقليم ذكي للفواصل والمسافات الزائدة من الآخر.
 * يدعم الاستدعاء القديم formatTitle(label, durationStr, tail) والاستدعاء المباشر formatTitle(title, maxLen).
 */
function formatTitle(titleOrLabel, durationStr, tail) {
  if (durationStr !== undefined && tail !== undefined) {
    const combined = `${titleOrLabel} | ${durationStr} — ${tail}`;
    return formatTitle(combined, 100);
  }
  const maxLen = (typeof durationStr === 'number') ? durationStr : 100;
  if (typeof titleOrLabel !== 'string') return '';
  const str = titleOrLabel.trim();
  if (str.length <= maxLen) {
    return str;
  }
  let trimmed = str.slice(0, maxLen).trimEnd();
  trimmed = trimmed.replace(/[\s|—–\-,،(]+$/, '').trimEnd();
  return trimmed || str.slice(0, maxLen);
}

/**
 * خريطة عناوين الضوضاء المخصصة لكل نوع (3 عناوين مميزة لكل preset لتفادي تكرار العناوين وخطر سياسة المحتوى المتكرر).
 */
const NOISE_TITLES = {
  white_noise: [
    D => `White Noise Black Screen 🌙 ${D} for Deep Sleep, Study & Focus | No Talking`,
    D => `White Noise for Sleeping 🌙 ${D} Black Screen | Steady & Calm, No Music`,
    D => `[Black Screen] White Noise ${D} | Fall Asleep Faster, No Talking`,
  ],
  brown_noise: [
    D => `Brown Noise for Deep Sleep 🟤 Smooth, Low & Steady | ${D} Black Screen`,
    D => `Brown Noise Black Screen ${D} | Calm the Room & Sleep Through the Night`,
    D => `Deep Brown Noise for Sleeping | ${D} Dark Screen, No Music`,
  ],
  pink_noise: [
    D => `Pink Noise for Sleep 🌸 Soft & Balanced | ${D} Black Screen`,
    D => `Pink Noise Black Screen ${D} | Gentle Sound to Sleep Deeply`,
    D => `[Dark Screen] Soft Pink Noise ${D} | No Music, No Talking`,
  ],
  green_noise: [
    D => `Green Noise for Sleeping 🌿 Calm Nature-Like Hum | ${D} Black Screen`,
    D => `Green Noise Black Screen ${D} | Soft Mid-Tones for Deep Rest`,
    D => `[Dark Screen] Green Noise ${D} | Peaceful Sleep Sound, No Music`,
  ],
  rain_brown_noise: [
    D => `Rain & Brown Noise for Sleeping 🌧️ Soft Rain Over Deep Noise | ${D} Black Screen`,
    D => `Rain + Brown Noise Black Screen ${D} | Gentle Rain to Drift Off`,
    D => `[Dark Screen] Gentle Rain with Brown Noise ${D} | No Thunder, No Music`,
  ],
  ac_noise: [
    D => `Air Conditioner Sound for Sleeping ❄️ Steady Cool Hum | ${D} Black Screen`,
    D => `AC White Noise Black Screen ${D} | Cool Room Hum to Fall Asleep`,
    D => `[Dark Screen] Air Conditioner Hum ${D} | Constant Sound, No Music`,
  ],
  heater_fan: [
    D => `Heater Fan Sound for Sleeping 🔥 Warm Cozy Hum | ${D} Black Screen`,
    D => `Heater Fan White Noise Black Screen ${D} | Warm Room Sound to Sleep`,
    D => `[Dark Screen] Space Heater Fan ${D} | Steady Hum, No Music`,
  ],
  fan_noise: [
    D => `Fan Sound for Sleeping 🌀 Steady Box Fan Hum | ${D} Black Screen`,
    D => `Fan White Noise Black Screen ${D} | Constant Breeze Sound for Sleep`,
    D => `[Dark Screen] Box Fan Noise ${D} | All Night, No Music`,
  ],
};

/**
 * توليد العنوان حسب الصيغة المناسبة (0..3) مع شاشة سوداء (B) أو بدونها (N) أو كديكور تلفاز.
 */
function buildTitle({
  label,
  durationStr,
  isArabic,
  hasBlackScreen,
  seedIndex,
  isDecor = false,
  purpose = 'sleep',
  presetId = '',
  sound = null,
  recipes = [],
  files = [],
  soundLabelsEn = [],
  featWinningTitles,
}) {
  const pid = String(presetId || '').toLowerCase();
  const presetDef = (pid && Array.isArray(AMBIENT_PRESETS))
    ? AMBIENT_PRESETS.find(p => p && p.id === pid)
    : null;
  let rawLabel = (typeof label === 'string' && label.trim()) ? label.trim() : '';
  if ((!rawLabel || rawLabel.toLowerCase() === 'ambient') && !isArabic && presetDef && presetDef.labelEn) {
    rawLabel = presetDef.labelEn;
  } else if ((!rawLabel || rawLabel === 'أمبيانت') && isArabic && presetDef && presetDef.label) {
    rawLabel = presetDef.label;
  }
  const L = isArabic ? titleLabelAr(rawLabel) : titleLabelEn(rawLabel);
  const D = durationStr;
  let raw = '';

  // نسخة الدراسة والتركيز: صياغة إنتاجية ودراسة خالية تماماً من النوم والشاشة السوداء
  if (purpose === 'focus') {
    if (isArabic) {
      const cleanL = L.replace(/نوم/g, 'تركيز').trim();
      switch (seedIndex) {
        case 0:
          raw = `${cleanL} للدراسة والتركيز | ${D} أجواء عمل عميق، بدون موسيقى`;
          break;
        case 1:
          raw = `${D} ${cleanL} | أصوات دراسة وتركيز وإنتاجية (بدون موسيقى)`;
          break;
        case 2:
          raw = `ادرس مع ${cleanL} | ${D} أجواء تركيز، بدون كلام`;
          break;
        case 3:
        default:
          raw = `${D} من ${cleanL} | أصوات دراسة وتركيز عميق، بدون موسيقى`;
          break;
      }
    } else {
      const cleanL = L.replace(/\bsleep(?:ing)?\b/gi, 'Focus').trim();
      switch (seedIndex) {
        case 0:
          raw = `${cleanL} for Study & Focus | ${D} Deep Work Ambience, No Music`;
          break;
        case 1:
          raw = `${D} ${cleanL} | Study, Focus & Productivity Sounds (No Music)`;
          break;
        case 2:
          raw = `Study With ${cleanL} | ${D} Focus Ambience, No Talking`;
          break;
        case 3:
        default:
          raw = `${D} of ${cleanL} | Deep Focus & Study Ambience, No Music`;
          break;
      }
    }
    return formatTitle(raw, 100);
  }

  const hasNawm = isArabic && /نوم/.test(L);
  const hasSleep = !isArabic && /sleep/i.test(L);

  if (isDecor && !hasBlackScreen) {
    if (isArabic) {
      switch (seedIndex) {
        case 0:
          raw = `${L} للتلفاز ${D} — صوت طقطقة الحطب بدون موسيقى`;
          break;
        case 1:
          raw = `${L} ${D} | أجواء دافئة للتلفاز، بدون موسيقى`;
          break;
        case 2:
          raw = hasNawm
            ? `${D} ${L} — ديكور دافئ للتلفاز، بدون موسيقى`
            : `${D} ${L} — ديكور دافئ للتلفاز والنوم، بدون موسيقى`;
          break;
        case 3:
        default:
          raw = `${L} ${D} | صوت نار هادئ للاسترخاء، بدون موسيقى ولا كلام`;
          break;
      }
    } else {
      switch (seedIndex) {
        case 0:
          raw = `${L} for TV ${D} | Crackling Fire Sounds, No Music`;
          break;
        case 1:
          raw = `Cozy ${L} ${D} | Relaxing Fireplace Ambience for TV`;
          break;
        case 2:
          raw = hasSleep
            ? `${D} ${L} | Warm Crackling Fire for TV, No Music`
            : `${D} ${L} | Warm Crackling Fire for Sleep & TV, No Music`;
          break;
        case 3:
        default:
          raw = `${L} ${D} — Fireplace Screensaver, No Music, No Talking`;
          break;
      }
    }
    return formatTitle(raw, 100);
  }

  if (isArabic) {
    switch (seedIndex) {
      case 0:
        raw = hasBlackScreen
          ? (hasNawm ? `${L} | ${D} شاشة سوداء — بدون موسيقى ولا كلام` : `${L} للنوم | ${D} شاشة سوداء — بدون موسيقى ولا كلام`)
          : (hasNawm ? `${L} | ${D} — بدون موسيقى ولا كلام` : `${L} للنوم | ${D} — بدون موسيقى ولا كلام`);
        break;
      case 1:
        raw = hasBlackScreen
          ? (hasNawm ? `${L} ${D} — استرخاء عميق بدون موسيقى | شاشة سوداء` : `${L} ${D} — نوم عميق بدون موسيقى | شاشة سوداء`)
          : (hasNawm ? `${L} ${D} — استرخاء عميق بدون موسيقى` : `${L} ${D} — نوم عميق واسترخاء بدون موسيقى`);
        break;
      case 2:
        raw = hasBlackScreen
          ? (hasNawm ? `${L} | ${D} بدون موسيقى (شاشة سوداء)` : `${L} للنوم السريع | ${D} بدون موسيقى (شاشة سوداء)`)
          : (hasNawm ? `${L} | ${D} بدون موسيقى` : `${L} للنوم السريع | ${D} بدون موسيقى`);
        break;
      case 3:
      default:
        raw = hasBlackScreen
          ? (hasNawm ? `${D} ${L} بدون موسيقى — للاسترخاء | شاشة سوداء` : `${D} ${L} بدون موسيقى — للنوم والاسترخاء | شاشة سوداء`)
          : (hasNawm ? `${D} ${L} بدون موسيقى — للدراسة والاسترخاء` : `${D} ${L} بدون موسيقى — للنوم والدراسة والاسترخاء`);
        break;
    }
  } else {
    const winningEnabled = (featWinningTitles !== undefined)
      ? featWinningTitles !== false
      : (loadPrefsSafe() ? loadPrefsSafe().featWinningTitles !== false : true);

    // ميزة العناوين الفائزة لفيديوهات النوم بشاشة سوداء بالإنجليزي (hasBlackScreen && purpose !== 'focus' && !isDecor)
    if (hasBlackScreen && purpose !== 'focus' && !isDecor && winningEnabled) {
      const pid = String(presetId || '').toLowerCase();
      const rList = Array.isArray(recipes) ? recipes : (sound && Array.isArray(sound.recipes) ? sound.recipes : []);
      const fList = Array.isArray(files) ? files : (sound && Array.isArray(sound.files) ? sound.files : []);
      const lblList = Array.isArray(soundLabelsEn) ? soundLabelsEn : [];
      const hasThunder = pid.includes('thunder') ||
        rList.some(r => String(r).toLowerCase().includes('thunder')) ||
        fList.some(f => String(f).toLowerCase().includes('thunder')) ||
        lblList.some(l => String(l).toLowerCase().includes('thunder'));

      const RAIN_PRESET_IDS = new Set([
        'rain', 'rainy_forest', 'tent_rain', 'damascus_rain',
        'cozy_window_rain', 'heavy_rain_roof', 'rain_in_car',
      ]);
      const isRainScene = pid.includes('rain') || RAIN_PRESET_IDS.has(pid);
      const isRain = isRainScene || /rain/i.test(label || '') || /rain/i.test(L || '');
      const t3Emoji = isRain ? '🌧️' : '🌙';
      const canHaveNoThunder = isRainScene && !hasThunder;

      let handled = false;
      const noiseSeed = Math.abs(Number(seedIndex) || 0) % 3;

      if (pid === 'deep_brown_noise') {
        handled = true;
        switch (noiseSeed) {
          case 0:
            raw = `Weighted Brown Noise 🤎 Like a Heavy Blanket of Sound | ${D} Black Screen`;
            break;
          case 1:
            raw = `Heavy Brown Noise for Deep Sleep 🤎 Feels Like a Weighted Blanket | ${D} Dark Screen`;
            break;
          case 2:
          default:
            raw = `[Black Screen] Weighted Brown Noise | ${D} of Deep, Heavy Sound to Sleep Through`;
            break;
        }
      } else if (Object.prototype.hasOwnProperty.call(NOISE_TITLES, pid)) {
        handled = true;
        const templates = NOISE_TITLES[pid];
        const fn = templates[noiseSeed] || templates[0];
        raw = typeof fn === 'function' ? fn(D) : String(fn).replace(/\$\{D\}/g, D);
      }

      if (handled) {
        if (raw.length > 100 && raw.includes('|')) {
          const lastPipe = raw.lastIndexOf('|');
          raw = raw.slice(0, lastPipe).trim();
        }
      } else {
        switch (seedIndex) {
          case 0: {
            if (hasSleep) {
              raw = `Rest Easy Tonight 🌙 ${L} | ${D} Black Screen`;
            } else {
              const t0Full = `Sleep Easy Tonight 🌙 ${L} to Relax Deeply & Rest Well | ${D} Black Screen`;
              raw = t0Full.length <= 100 ? t0Full : `Sleep Easy Tonight 🌙 ${L} | ${D} Black Screen`;
            }
            break;
          }
          case 1: {
            if (hasSleep) {
              const t1Full = `Drift Off with ${L} | ${D} Black Screen, Calm & Steady`;
              raw = t1Full.length <= 100 ? t1Full : `Drift Off with ${L} | ${D} Black Screen`;
            } else {
              const t1Full = `Fall Asleep Faster with ${L} | ${D} Black Screen, Calm & Steady`;
              raw = t1Full.length <= 100 ? t1Full : `Fall Asleep Faster with ${L} | ${D} Black Screen`;
            }
            break;
          }
          case 2: {
            const baseT2 = `[Black Screen] ${L} | ${D} to Rest Deeply, No Music`;
            if (canHaveNoThunder) {
              const withNoThunder = `[Black Screen] ${L} – No Thunder | ${D} to Rest Deeply, No Music`;
              raw = withNoThunder.length <= 100 ? withNoThunder : baseT2;
            } else {
              raw = baseT2;
            }
            break;
          }
          case 3:
          default: {
            if (hasSleep) {
              raw = `Let the Day Go ${t3Emoji} ${L} | ${D} Dark Screen, No Talking`;
            } else {
              const t3Full = `Let the Day Go ${t3Emoji} ${L} for Deep Sleep | ${D} Dark Screen, No Talking`;
              raw = t3Full.length <= 100 ? t3Full : `Let the Day Go ${t3Emoji} ${L} | ${D} Dark Screen, No Talking`;
            }
            break;
          }
        }
      }
    } else {
      switch (seedIndex) {
        case 0:
          raw = hasBlackScreen
            ? (hasSleep ? `${L} ${D} | Black Screen, No Music, No Talking` : `${L} for Sleeping ${D} | Black Screen, No Music, No Talking`)
            : (hasSleep ? `${L} ${D} | No Music, No Talking` : `${L} for Sleeping ${D} | No Music, No Talking`);
          break;
        case 1:
          raw = hasBlackScreen
            ? (hasSleep ? `${L} ${D} Black Screen — Deep Relaxation, No Music` : `${L} ${D} Black Screen — Deep Sleep, No Music`)
            : (hasSleep ? `${L} ${D} — Deep Relaxation, No Music` : `${L} ${D} — Deep Sleep & Relaxation, No Music`);
          break;
        case 2:
          raw = hasBlackScreen
            ? (hasSleep ? `${L} ${D} | Black Screen, No Music` : `Fall Asleep Fast to ${L} | ${D}, Black Screen, No Music`)
            : (hasSleep ? `${L} ${D} | No Music` : `Fall Asleep Fast to ${L} | ${D}, No Music`);
          break;
        case 3:
        default:
          raw = hasBlackScreen
            ? (hasSleep ? `${D} of ${L} | Black Screen, No Music, No Talking` : `${D} of ${L} | Black Screen Sleep Sounds, No Music, No Talking`)
            : (hasSleep ? `${D} of ${L} | Calming Sounds, No Music, No Talking` : `${D} of ${L} | Sleep & Study Sounds, No Music, No Talking`);
          break;
      }
    }
  }

  return formatTitle(raw, 100);
}

/**
 * دالة صرفة تحدد نوع مصدر الصوت للعملية أو الإعدادات:
 * 'generated' (مولّد برمجياً فقط أو افتراضي)
 * 'real' (تسجيل حقيقي فقط)
 * 'mixed' (مختلط: تسجيل حقيقي + وصفات مولّدة)
 * @param {object} [job]
 * @returns {'generated' | 'real' | 'mixed'}
 */
function soundOriginKind(job) {
  if (!job || typeof job !== 'object') {
    return 'generated';
  }

  if (job.soundOrigin === 'real' || job.soundOrigin === 'generated' || job.soundOrigin === 'mixed') {
    return job.soundOrigin;
  }
  if (job.soundOriginKind === 'real' || job.soundOriginKind === 'generated' || job.soundOriginKind === 'mixed') {
    return job.soundOriginKind;
  }

  const soundObj = (job.sound && typeof job.sound === 'object') ? job.sound : null;

  // الوصفات المولدة برمجياً
  const recipes = Array.isArray(soundObj?.recipes)
    ? soundObj.recipes
    : (Array.isArray(job.recipes) ? job.recipes : []);
  const generatedCount = (typeof job.generatedCount === 'number')
    ? job.generatedCount
    : recipes.length;
  const hasGenerated = generatedCount > 0 || recipes.length > 0;

  // التسجيلات الحقيقية
  const files = Array.isArray(soundObj?.files)
    ? soundObj.files
    : (Array.isArray(job.files) ? job.files : []);
  const libraryReplaced = Array.isArray(job.libraryReplaced)
    ? job.libraryReplaced
    : (Array.isArray(soundObj?.libraryReplaced) ? soundObj.libraryReplaced : []);
  const realRecordings = Array.isArray(job.realRecordings)
    ? job.realRecordings
    : (Array.isArray(soundObj?.realRecordings) ? soundObj.realRecordings : []);

  const realCount = (typeof job.realRecordingCount === 'number')
    ? job.realRecordingCount
    : (files.length + libraryReplaced.length + realRecordings.length);

  const hasReal = realCount > 0 ||
    files.length > 0 ||
    libraryReplaced.length > 0 ||
    realRecordings.length > 0 ||
    Boolean(job.soundFromFiles);

  if (hasReal && hasGenerated) {
    return 'mixed';
  }
  if (hasReal) {
    return 'real';
  }
  return 'generated';
}

/**
 * بناء نص الوصف العربي.
 */
function buildDescriptionAr({
  label,
  durationStr,
  soundLabels,
  soundFromFiles,
  hashtags,
  hasBlackScreen,
  blackScreenAfterSeconds,
  isNoiseOrBaby = false,
  isDecor = false,
  presetId = '',
  realFootage = false,
  smartSleep = false,
  stereo3d = false,
  evolvingNight = false,
  visualGrade = null,
  soundOrigin,
  realRecordingCount = 0,
  generatedCount = 0,
  sound,
  recipes,
  files,
  libraryReplaced,
  realRecordings,
  purpose = 'sleep',
} = {}) {
  const origin = soundOrigin || soundOriginKind({
    soundOrigin,
    realRecordingCount,
    generatedCount,
    soundFromFiles,
    sound,
    recipes,
    files,
    libraryReplaced,
    realRecordings,
  });
  const L = (typeof label === 'string' && label.trim()) ? label.trim() : 'أمبيانت';
  const D = (typeof durationStr === 'string' && durationStr.trim()) ? durationStr.trim() : 'ساعة واحدة';

  const isFocus = purpose === 'focus';
  const bsNum = Number(blackScreenAfterSeconds);
  let bsNote = '';
  if (!isFocus && hasBlackScreen && Number.isFinite(bsNum) && bsNum > 0) {
    const mins = Math.max(1, Math.round(bsNum / 60));
    let minsLabel = `${mins} دقيقة`;
    if (mins === 1) minsLabel = 'دقيقة واحدة';
    else if (mins === 2) minsLabel = 'دقيقتين';
    else if (mins >= 3 && mins <= 10) minsLabel = `${mins} دقائق`;
    bsNote = ` الشاشة بتصير سوداء بعد ${minsLabel} حتى ما يزعجك الضو.`;
  }

  let p0;
  if (isFocus) {
    p0 = `${D} من ${L} بدون أي موسيقى ولا كلام — للدراسة والتركيز والقراءة والعمل العميق.`;
  } else if (isDecor && !hasBlackScreen) {
    p0 = `${D} من ${L} بدون أي موسيقى ولا كلام — شغّله على التلفاز لأجواء دافئة، أو للنوم والقراءة.`;
  } else if (isNoiseOrBaby) {
    p0 = `${D} من ${L} — ضوضاء صافية بدون أي موسيقى ولا كلام — للنوم العميق والاسترخاء.${bsNote}`;
  } else {
    p0 = `${D} من ${L} بدون أي موسيقى ولا كلام — للنوم العميق والاسترخاء.${bsNote}`;
  }

  let pUsage;
  if (isFocus) {
    pUsage = 'مناسب: للدراسة، العمل العميق، القراءة، البرمجة، وجلسات التركيز.';
  } else if (isBabyPreset(presetId)) {
    pUsage = 'مناسب: تنويم الطفل، تهدئة البكاء، ونوم الليل الطويل.';
  } else if (isDecorPreset(presetId) || isDecor) {
    pUsage = 'مناسب: أجواء دافئة على التلفاز، سهرة هادئة، القراءة، أو الغفوة.';
  } else {
    pUsage = 'مناسب: قبل النوم، لتهدئة المساء بعد يوم طويل، للقراءة والدراسة، وللتركيز بالشغل.';
  }

  const p1 = isFocus
    ? 'فيديو أمبيانت مهدئ بجودة عالية، صُمم خصيصاً لمساعدتك على الدراسة بتركيز، والقراءة، والعمل العميق. تشغيل مستمر بدون كلام وبدون قفزات مفاجئة في الصوت ليوفر لك بيئة صوتية هادئة وغير مشتتة.'
    : (isNoiseOrBaby
      ? 'صوت نقي وثابت بجودة عالية، صُمم خصيصاً لمساعدتك على الاسترخاء، والنوم العميق، والدراسة بتركيز، أو تهدئة طفلك. تشغيل مستمر بدون كلام وبدون قفزات مفاجئة في الصوت ليوفر لك بيئة صوتية مريحة وغير مشتتة.'
      : 'فيديو أمبيانت مهدئ بجودة عالية، صُمم خصيصاً لمساعدتك على الاسترخاء، والنوم العميق، والدراسة بتركيز، أو التهدئة بعد يوم عمل طويل. تشغيل مستمر بدون كلام وبدون قفزات مفاجئة في الصوت ليوفر لك بيئة صوتية مريحة وغير مشتتة.');

  let p2Sound;
  if (soundLabels && soundLabels.length > 0) {
    p2Sound = `الأصوات المستخدمة في هذا الفيديو: ${soundLabels.join('، ')}.`;
  } else {
    p2Sound = 'هذا الفيديو صامت (مرئيات طبيعية هادئة فقط بدون مؤثرات صوتية).';
  }

  const p2Files = soundFromFiles
    ? '\nتنويه: جزء من المؤثرات الصوتية مأخوذ من ملفات الصوت الخاصة بصانع المحتوى.'
    : '';

  const p3Use = isFocus
    ? 'طريقة الاستخدام المقترحة: شغّل الفيديو في الخلفية أثناء الدراسة أو العمل أو القراءة، واضبط مستوى الصوت على درجة معتدلة لحجب المشتتات والمساعدة على التركيز المستمر.'
    : 'طريقة الاستخدام المقترحة: شغّل الفيديو عبر شاشة التلفاز أو مكبر صوت هادئ، واضبط مستوى الصوت على درجة منخفضة ومريحة للنوم، ويمكنك تفعيل مؤقت النوم (Sleep Timer) على جهازك لو أردت إيقاف التشغيل تلقائياً.';

  const parts = [
    p0,
    pUsage,
    p1,
    `${p2Sound}${p2Files}`,
    p3Use,
  ];

  if (presetId === 'deep_brown_noise') {
    parts.push('صممنا هذه الضوضاء البنية بتركيز ثقلها في الترددات المنخفضة والوسطى لتعطي إحساساً كبطانية صوتية دافئة وثقيلة.');
  }

  if (hasBlackScreen && Number.isFinite(bsNum) && bsNum > 0) {
    const timeStr = formatTimestamp(bsNum);
    parts.push(`00:00 ${L}\n${timeStr} شاشة سوداء`);
  }

  if (realFootage === true) {
    parts.push('المشاهد لقطات فيديو حقيقية (مش مولّدة بالذكاء الاصطناعي).');
  }

  if (visualGrade) {
    const isDecorScene = isDecorPreset(presetId) || Boolean(isDecor);
    const stereoTag = stereo3d ? ' ومزج 3D' : '';
    let visualLine;
    if (origin === 'real') {
      visualLine = isDecorScene
        ? `🎨 تسجيل حقيقي (معالج: تكرار سلس وتوحيد جهارة${stereoTag}) + لقطة حقيقية معالجة لونياً — مش إعادة رفع.`
        : `🎨 تسجيل حقيقي (معالج: تكرار سلس وتوحيد جهارة${stereoTag}) + لقطة حقيقية معالجة بصرياً (تدريج لوني وحركة كاميرا هادئة) — مش إعادة رفع.`;
    } else if (origin === 'mixed') {
      visualLine = isDecorScene
        ? '🎨 تسجيل حقيقي + طبقات صوت مولّدة (Real recording + generated layers) + لقطة حقيقية معالجة لونياً — مش إعادة رفع.'
        : '🎨 تسجيل حقيقي + طبقات صوت مولّدة (Real recording + generated layers) + لقطة حقيقية معالجة بصرياً (تدريج لوني وحركة كاميرا هادئة) — مش إعادة رفع.';
    } else {
      visualLine = isDecorScene
        ? '🎨 صوت مصمّم بالكامل + لقطة حقيقية معالجة بصرياً (تدريج لوني) — مش إعادة رفع.'
        : '🎨 صوت مصمّم بالكامل + لقطة حقيقية معالجة بصرياً (تدريج لوني وحركة كاميرا هادئة) — مش إعادة رفع.';
    }
    parts.push(visualLine);
  }

  if (evolvingNight === true) {
    const pid = typeof presetId === 'string' ? presetId.toLowerCase() : '';
    const isFire = pid.includes('fire') || pid.includes('campfire');
    parts.push(
      isFire
        ? '🔥 النار بتبلّش أقوى وبتهدى تدريجياً على الساعات — متل موقد حقيقي.'
        : '🌧️ الليلة بتتطوّر: بتبلّش أغزر وبتهدى تدريجياً على الساعات (بدون قفزات) — متل مطر حقيقي بيخفّ لآخر الليل.'
    );
  }

  if (smartSleep === true) {
    parts.push('🌙 الصوت بيخفّ تدريجياً بعد 45 دقيقة (10 ديسيبل على نص ساعة) حتى ما يزعج نومك العميق — مستوحى من دراسة جامعة بنسلفانيا 2026 عن الضوضاء أثناء النوم. مش نصيحة طبية.');
  }

  if (stereo3d === true) {
    parts.push('🎧 صوت ستيريو ثلاثي الأبعاد — الأفضل بالسماعات.');
  }

  parts.push(Array.isArray(hashtags) ? hashtags.join(' ') : '');

  const full = parts.filter(Boolean).join('\n\n');
  return full.length > 4500 ? full.slice(0, 4500).trimEnd() : full;
}

/**
 * بناء نص الوصف الإنجليزي.
 */
// ── تنويع صياغة الوصف (سياسة يوتيوب inauthentic content، تموز 2026: الأوصاف القالبية المتطابقة خطر).
// كل فيديو بياخد صياغة حسب seed تبعه؛ بدون seed = الصياغة الأصلية حرفياً (index 0).
const DESC_VARIANTS = {
  p1: [
    'A calming high-quality ambient video designed for deep sleep, relaxation, study, and focus, or unwinding after a busy day. Continuous playback with no talking and no sudden volume jumps, creating a steady and peaceful background atmosphere.',
    'Made to stay in the background for hours: steady, calm, and free of talking or sudden loud moments — so you can fall asleep, read, or work without distraction.',
    'One long, uninterrupted scene with a carefully balanced soundscape. No voices, no music, and no abrupt volume changes — just a quiet atmosphere for rest and focus.',
    'Built for long listening sessions: the sound is level-matched and looped seamlessly, so nothing jumps out and nothing breaks the mood.',
  ],
  // صياغات الفقرة الأولى المخصصة للدراسة والتركيز
  p1Focus: [
    'A high-quality ambient background designed specifically for study, deep work, reading, and intense focus. Continuous playback with no talking, no music, and no sudden volume jumps, keeping your workspace peaceful and distraction-free.',
    'Built for long study and focus sessions: steady, calm, and free of voices or abrupt volume changes — so you can study, code, or read without losing your flow.',
    'One uninterrupted scene with a carefully balanced ambient soundscape. No talking, no music, and no distractions — just a consistent sound environment for productivity and concentration.',
    'Designed to stay in the background while you work or study: seamless looping and matched audio levels ensure your focus remains unbroken for hours.',
  ],
  p1Noise: [
    'A pure high-quality soundscape designed for deep sleep, relaxation, baby sleep, study, and focus. Continuous playback with no talking and no sudden volume jumps, creating a steady and peaceful background atmosphere.',
    'A steady, even noise with no voices, no music, and no sudden changes — useful for masking household sounds while you or your little one sleeps.',
    'Consistent from the first second to the last: one smooth noise layer, level-matched and free of jumps, for sleep, focus, or a calmer room.',
  ],
  use: [
    'How to use: Play this video on your TV or a bedside speaker, keep the volume at a gentle low level for sleep, and set a sleep timer on your device if you want it to turn off automatically.',
    'Tip: keep the volume low — just above the noise in your room — and use the sleep timer on your device if you would like it to stop on its own.',
    'Best experienced at a soft volume on a TV, speaker, or headphones. Set a sleep timer if you want it to end after you drift off.',
  ],
  // نصائح الاستخدام المخصصة للدراسة والعمل العميق
  useFocus: [
    'How to use: Play this video in the background while studying, working, or reading. Set the volume to a comfortable moderate level to mask distractions and maintain focus.',
    'Tip: Keep the volume at a steady, moderate level to block background chatter and stay in the zone during long study sessions.',
    'Best experienced on speakers or headphones at a comfortable level while studying, coding, or reading to build an immersive focus atmosphere.',
  ],
};

function pickVariant(list, seed) {
  const n = Number(seed);
  if (!Number.isFinite(n)) return list[0];
  return list[Math.abs(Math.floor(n)) % list.length];
}

function buildDescriptionEn({
  label,
  durationStr,
  soundLabelsEn,
  soundFromFiles,
  hashtags,
  hasBlackScreen,
  blackScreenAfterSeconds,
  isNoiseOrBaby = false,
  isDecor = false,
  presetId = '',
  realFootage = false,
  smartSleep = false,
  stereo3d = false,
  evolvingNight = false,
  visualGrade = null,
  soundOrigin,
  realRecordingCount = 0,
  generatedCount = 0,
  sound,
  recipes,
  files,
  libraryReplaced,
  realRecordings,
  variantSeed,
  purpose = 'sleep',
} = {}) {
  const isFocus = purpose === 'focus';
  const origin = soundOrigin || soundOriginKind({
    soundOrigin,
    realRecordingCount,
    generatedCount,
    soundFromFiles,
    sound,
    recipes,
    files,
    libraryReplaced,
    realRecordings,
  });
  const rawL = (typeof label === 'string' && label.trim()) ? label.trim() : 'Ambient';
  // الاسم الكامل (فيه عبارة البحث متل «for Deep Sleep») بس Title Case متل العنوان
  const SMALL_WORDS = new Set(['a', 'an', 'and', 'for', 'of', 'on', 'in', 'to', 'the', 'with', 'under']);
  const L = rawL.split(/\s+/).map((w, i) => (i > 0 && SMALL_WORDS.has(w.toLowerCase()))
    ? w.toLowerCase()
    : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  const D = (typeof durationStr === 'string' && durationStr.trim()) ? durationStr.trim() : '1 Hour';

  const bsNum = Number(blackScreenAfterSeconds);
  let bsNote = '';
  if (!isFocus && hasBlackScreen && Number.isFinite(bsNum) && bsNum > 0) {
    const mins = Math.max(1, Math.round(bsNum / 60));
    const minsLabel = mins === 1 ? '1 minute' : `${mins} minutes`;
    bsNote = ` The screen fades to black after ${minsLabel} so the light won't disturb your sleep.`;
  }

  const sleepTail = /sleep/i.test(L) ? 'to help you rest and relax' : 'for deep sleep and relaxation';
  let p0;
  if (isFocus) {
    p0 = `${D} of ${L} with no music, no talking — for studying, deep work, reading, and focus.`;
  } else if (isDecor && !hasBlackScreen) {
    p0 = `${D} of ${L} with no music, no talking — play it on your TV for a cozy atmosphere, or for sleep and reading.`;
  } else if (isNoiseOrBaby) {
    p0 = `${D} of ${L} — pure noise with no music, no talking — ${sleepTail}.${bsNote}`;
  } else {
    p0 = `${D} of ${L} with no music, no talking — ${sleepTail}.${bsNote}`;
  }

  let pUsage;
  if (isFocus) {
    pUsage = 'Perfect for: studying, deep work, reading, coding, and focus sessions.';
  } else if (isBabyPreset(presetId)) {
    pUsage = 'Perfect for: putting your baby to sleep, calming crying, and long night sleep.';
  } else if (isDecorPreset(presetId) || isDecor) {
    pUsage = 'Perfect for: a cozy fireplace on your TV, quiet evenings, reading, or a nap.';
  } else {
    pUsage = 'Perfect for: winding down before bed, evening relaxation after a long day, reading, studying and deep focus.';
  }

  const p1 = isFocus
    ? pickVariant(DESC_VARIANTS.p1Focus, variantSeed)
    : (isNoiseOrBaby
      ? pickVariant(DESC_VARIANTS.p1Noise, variantSeed)
      : pickVariant(DESC_VARIANTS.p1, variantSeed));

  let p2Sound;
  if (soundLabelsEn && soundLabelsEn.length > 0) {
    p2Sound = `Sounds featured in this video: ${soundLabelsEn.join(', ')}.`;
  } else {
    p2Sound = 'This video is silent (calm natural visuals only, no audio effects).';
  }

  const p2Files = soundFromFiles
    ? '\nNote: Part of the audio in this video comes from the creator\'s own audio files.'
    : '';

  // seed مزاح (÷7) حتى ما تتلازم صياغة الاستخدام مع صياغة الفقرة الأولى دايماً
  const p3Use = isFocus
    ? pickVariant(DESC_VARIANTS.useFocus, Number.isFinite(Number(variantSeed)) ? Math.floor(Number(variantSeed) / 7) : undefined)
    : pickVariant(DESC_VARIANTS.use, Number.isFinite(Number(variantSeed)) ? Math.floor(Number(variantSeed) / 7) : undefined);

  const parts = [
    p0,
    pUsage,
    p1,
    `${p2Sound}${p2Files}`,
    p3Use,
  ];

  if (presetId === 'deep_brown_noise') {
    parts.push('We shaped this brown noise with its weight in the low-middle frequencies so it feels like a heavy blanket of sound.');
  }

  if (!isFocus && hasBlackScreen && Number.isFinite(bsNum) && bsNum > 0) {
    const timeStr = formatTimestamp(bsNum);
    parts.push(`00:00 ${L}\n${timeStr} Black screen`);
  }

  if (realFootage === true) {
    parts.push('Visuals are real filmed footage (not AI-generated).');
  }

  if (visualGrade) {
    const isDecorScene = isDecorPreset(presetId) || Boolean(isDecor);
    const stereoTag = stereo3d ? ', 3D stereo' : '';
    let visualLine;
    if (origin === 'real') {
      visualLine = isDecorScene
        ? `🎨 Real recording (processed: seamless loop, level-matched${stereoTag}) + real stock footage, visually treated (color grade) — not a re-upload.`
        : `🎨 Real recording (processed: seamless loop, level-matched${stereoTag}) + real stock footage, visually treated (color grade and gentle camera motion) — not a re-upload.`;
    } else if (origin === 'mixed') {
      visualLine = isDecorScene
        ? '🎨 Real recording + generated layers + real stock footage, visually treated (color grade) — not a re-upload.'
        : '🎨 Real recording + generated layers + real stock footage, visually treated (color grade and gentle camera motion) — not a re-upload.';
    } else {
      visualLine = isDecorScene
        ? '🎨 Fully designed sound + real footage, visually treated (color grade) — not a re-upload.'
        : '🎨 Fully designed sound + real footage, visually treated (color grade and gentle camera motion) — not a re-upload.';
    }
    parts.push(visualLine);
  }

  if (evolvingNight === true) {
    const pid = typeof presetId === 'string' ? presetId.toLowerCase() : '';
    const isFire = pid.includes('fire') || pid.includes('campfire');
    parts.push(
      isFire
        ? '🔥 The fire starts stronger and settles gradually over the hours — like a real hearth.'
        : '🌧️ An evolving night: it starts heavier and calms gradually over the hours (no jumps) — like real rain easing off toward morning.'
    );
  }

  if (smartSleep === true) {
    parts.push('🌙 Volume gently lowers after 45 minutes (−10 dB over 30 min) so it stays out of the way of deep sleep — inspired by a 2026 University of Pennsylvania sleep study on overnight noise. Not medical advice.');
  }

  if (stereo3d === true) {
    parts.push('🎧 3D stereo sound — best with headphones.');
  }

  parts.push(Array.isArray(hashtags) ? hashtags.join(' ') : '');

  const full = parts.filter(Boolean).join('\n\n');
  return full.length > 4500 ? full.slice(0, 4500).trimEnd() : full;
}

/**
 * نصائح النشر باللغة العربية (شامية مبسّطة ومباشرة وعملية).
 */
function buildTipsAr({ soundFromFiles, presetId, realRecordingCount = 0, generatedCount = 0, noMidroll = false, soundOrigin } = {}) {
  const audienceTip = (presetId === 'baby_sleep')
    ? 'اختار «مخصص للأطفال: لا» إذا المحتوى للأهل بيشغّلوه للطفل — راجع سياسة يوتيوب للمحتوى الموجّه للأطفال قبل النشر.'
    : 'حدد خيار فئة الجمهور بأمانة (اختر \'ليس مخصصاً للأطفال\' إذا كان المحتوى عاماً للكبار).';

  const origin = soundOrigin || soundOriginKind({ soundFromFiles, realRecordingCount, generatedCount });

  let disclosureTip;
  if (soundFromFiles) {
    disclosureTip = 'إذا سألك يوتيوب عن إفصاح المحتوى التوليدي أو المعدل، جاوب بصدق حسب مصدر المقاطع المستخدمة.';
  } else if (origin === 'mixed') {
    disclosureTip = 'إذا سألك يوتيوب عن إفصاح المحتوى المعدّل، جاوب بصدق: الصوت خليط من تسجيل حقيقي وأصوات مولّدة برمجياً، والمرئيات لقطات حقيقية.';
  } else if (origin === 'real') {
    disclosureTip = 'إذا سألك يوتيوب عن إفصاح المحتوى المعدّل، جاوب بصدق: الصوت تسجيل حقيقي (مكرّر وموحّد الجهارة بالبرنامج)، والمرئيات لقطات حقيقية.';
  } else {
    disclosureTip = 'إذا سألك يوتيوب عن إفصاح المحتوى التوليدي أو المعدل، جاوب بصدق (الأصوات مولدة برمجياً عبر البرنامج).';
  }

  const tips = [
    'انشرها «عامة» — الفيديوهات الخاصة وغير المدرجة ما بتنحسب ساعاتها لبرنامج الشركاء.',
    'سباق الربح: 1,000 مشترك + 4,000 ساعة قبل 1/2/2027 — بعدها الشرط بيصير 8,000 ساعة. الفيديوهات الطويلة (8–12 ساعة) أسرع طريق.',
    'طفّي الإعلانات الوسطية (Mid-roll): YouTube Studio ← تحقيق الربح ← أوقف إعلانات منتصف الفيديو. أكبر شكوى عند مشاهدي النوم هي إعلان بيصحّيهم.',
    'ارفع العناوين التلاتة والصور التلاتة بميزة «اختبار ومقارنة» — يوتيوب بيختار الفائز حسب وقت المشاهدة مو النقرات، فخلّي العنوان صادق للمحتوى.',
    'ارفع النسخ بأطوال مختلفة (1 و3 و8 و12 ساعة) — كل طول فيديو مستقل بيجيب بحث مختلف.',
    'ارفع الفيديو كفيديو طويل عادي، مو كفيديو قصير (Shorts).',
    'حط أول 3 هاشتاغات رئيسية ببداية الوصف ليظهروا بشكل بارز فوق العنوان.',
    'اختار صورة مصغرة (ثمنيل) واضحة ومريحة من لقطات الفيديو مع أقل قدر ممكن من النصوص.',
    audienceTip,
    disclosureTip,
    'عند استخدام ملفات صوتية من جهازك، تأكد من امتلاكك حقوق الملكية الفكرية والتراخيص اللازمة.',
    'ضيف الفيديو لقائمة تشغيل متخصصة (مثل أصوات النوم أو أجواء الاسترخاء) لتحسين وقت المشاهدة المتواصل.',
    'جرّب أول 30 ثانية ووازن مستوى الصوت على السماعات وعلى الشاشة قبل ما تنشر الفيديو للعامة.',
  ];

  if (noMidroll) {
    tips.unshift('الخيار مفعّل: تأكد إنه الإعلانات الوسطية فعلاً مطفية بـStudio لهالفيديو.');
  }

  return tips;
}

/**
 * نصائح النشر باللغة الإنجليزية (عملية وغير ترويجية).
 */
function buildTipsEn({ soundFromFiles, presetId, realRecordingCount = 0, generatedCount = 0, noMidroll = false, soundOrigin } = {}) {
  const audienceTip = (presetId === 'baby_sleep')
    ? "Select 'Made for kids: No' if the content is meant for parents playing it for their baby — review YouTube's Made for Kids policy before publishing."
    : "Set the audience option honestly (select 'Not made for kids' for general ambient content).";

  const origin = soundOrigin || soundOriginKind({ soundFromFiles, realRecordingCount, generatedCount });

  let disclosureTip;
  if (soundFromFiles) {
    disclosureTip = 'If YouTube asks about altered or synthetic content, answer truthfully based on your audio sources.';
  } else if (origin === 'mixed') {
    disclosureTip = 'If YouTube asks about altered or synthetic content, answer truthfully: the audio mixes a real recording with software-generated sound, and the visuals are real footage.';
  } else if (origin === 'real') {
    disclosureTip = 'If YouTube asks about altered or synthetic content, answer truthfully: the audio is a real recording (looped and loudness-matched by the app), and the visuals are real footage.';
  } else {
    disclosureTip = 'If YouTube asks about altered or synthetic content, answer truthfully (ambient audio is software-generated).';
  }

  const tips = [
    "Publish as Public — private and unlisted videos don't count toward YPP watch hours.",
    'YPP race: 1,000 subscribers + 4,000 hours before Feb 1, 2027 — after that the bar is 8,000 hours. Long uploads (8–12h) are the fastest route.',
    'Disable mid-roll ads (Mid-roll): YouTube Studio → Monetization → Turn off mid-roll ads. The biggest complaint from sleep viewers is an ad waking them up.',
    'Upload the 3 titles and 3 thumbnails to Test & Compare — YouTube picks the winner by watch time, not clicks, so keep titles honest.',
    'Upload versions in different lengths (1, 3, 8, and 12 hours) — each duration is an independent video capturing different search traffic.',
    'Upload as a regular long-form video, not as a YouTube Short.',
    'Place the 3 main hashtags at the start of the description so they appear above the title.',
    'Select a clean, scenic thumbnail frame with little or no text.',
    audienceTip,
    disclosureTip,
    'When using your own audio files, make sure you hold the full rights and licenses.',
    'Add the video to a themed playlist (e.g., Sleep Sounds, Relaxation) to encourage longer listening sessions.',
    'Test the first 30 seconds and verify the volume on speakers and headphones before publishing.',
  ];

  if (noMidroll) {
    tips.unshift('Option enabled: make sure mid-roll ads are actually turned off in YouTube Studio for this video.');
  }

  return tips;
}

/**
 * يولد كائنات بيانات النشر للغتين العربية والإنجليزية.
 * @param {object} opts
 * @param {string} [opts.presetId]
 * @param {string} [opts.presetLabel]
 * @param {string} [opts.presetLabelEn]
 * @param {number} [opts.durationSeconds]
 * @param {string[]} [opts.soundLabels]
 * @param {string[]} [opts.soundLabelsEn]
 * @param {boolean} [opts.soundFromFiles]
 * @param {number} [opts.realRecordingCount]
 * @param {number} [opts.generatedCount]
 * @param {number} [opts.blackScreenAfterSeconds]
 * @param {number} [opts.seed]
 * @param {string} [opts.intensity]
 * @param {boolean} [opts.noMidroll]
 * @param {boolean} [opts.smartSleep]
 * @param {boolean} [opts.stereo3d]
 * @param {boolean} [opts.evolvingNight]
 * @returns {{ ar: { title: string, description: string, tags: string[], hashtags: string[], tips: string[] },
 *             en: { title: string, description: string, tags: string[], hashtags: string[], tips: string[] } }}
 */
function buildAmbientMetadata(opts = {}) {
  const safeOpts = (opts && typeof opts === 'object') ? opts : {};

  // خيار الغرض: 'sleep' (افتراضي) أو 'focus'
  const purpose = (safeOpts.purpose === 'focus') ? 'focus' : 'sleep';
  const isFocus = purpose === 'focus';

  const presetId = typeof safeOpts.presetId === 'string' ? safeOpts.presetId.trim() : '';
  const presetDef = (presetId && Array.isArray(AMBIENT_PRESETS))
    ? AMBIENT_PRESETS.find(p => p && p.id === presetId)
    : null;
  const theme = (presetId && Object.prototype.hasOwnProperty.call(THEMES, presetId))
    ? THEMES[presetId]
    : THEMES.default;

  const intensity = typeof safeOpts.intensity === 'string' ? safeOpts.intensity.trim() : '';
  const INTENSITY_PRESETS = new Set(['rain', 'rainy_forest', 'tent_rain', 'damascus_rain', 'fireplace', 'home_fireplace', 'campfire', 'heavy_rain_roof', 'rain_in_car']);
  const NOISE_OR_BABY_PRESETS = new Set([
    'brown_noise', 'deep_brown_noise', 'rain_brown_noise', 'white_noise', 'pink_noise', 'green_noise',
    'fan_noise', 'ac_noise', 'heater_fan', 'airplane_cabin', 'baby_sleep', 'womb_baby',
    'washing_machine', 'dryer_sound', 'shower_sound', 'summer_night_crickets',
  ]);
  const isNoiseOrBaby = NOISE_OR_BABY_PRESETS.has(presetId);

  const noMidroll = Boolean(safeOpts.noMidroll);
  // في نسخة الدراسة والتركيز: لا نوم ذكي (لا نريد خفض الصوت)
  const smartSleep = isFocus ? false : Boolean(safeOpts.smartSleep);
  const stereo3d = Boolean(safeOpts.stereo3d);
  const evolvingNight = Boolean(safeOpts.evolvingNight);
  const visualGrade = safeOpts.visualGrade || null;

  // المدة
  let dur = Number(safeOpts.durationSeconds);
  if (!Number.isFinite(dur) || dur <= 0) {
    dur = 3600;
  }
  const durAr = formatDurationAr(dur);
  const durEn = formatDurationEn(dur);

  // خيار الشاشة السوداء: معطّل تماماً في نسخة الدراسة والتركيز
  const bsRaw = Number(safeOpts.blackScreenAfterSeconds);
  const hasBlackScreen = isFocus ? false : (Number.isFinite(bsRaw) && bsRaw > 0 && bsRaw < dur);
  const blackScreenSeconds = hasBlackScreen ? bsRaw : null;

  // خيار بذرة التوليد (اختيار صيغة العنوان 0..3)
  const rawSeed = (typeof safeOpts.seed === 'number' && Number.isFinite(safeOpts.seed))
    ? safeOpts.seed
    : (typeof safeOpts.seed === 'string' && safeOpts.seed.trim() !== '' && Number.isFinite(Number(safeOpts.seed)))
      ? Number(safeOpts.seed)
      : 0;
  const seedIndex = Math.abs(Math.floor(rawSeed)) % 4;

  // التسميات مع حماية التسمية الإنجليزية من الحروف العربية
  const labelAr = (typeof safeOpts.presetLabel === 'string' && safeOpts.presetLabel.trim())
    ? safeOpts.presetLabel.trim()
    : (presetDef?.label || theme.defaultLabelAr);

  let labelEn = (typeof safeOpts.presetLabelEn === 'string' && safeOpts.presetLabelEn.trim())
    ? safeOpts.presetLabelEn.trim()
    : (presetDef?.labelEn || theme.defaultLabelEn);

  if (/[\u0600-\u06FF]/.test(labelEn)) {
    labelEn = presetDef?.labelEn || theme.defaultLabelEn;
  }

  if (labelEn === 'Ambient' && presetDef && presetDef.labelEn) {
    labelEn = presetDef.labelEn;
  }

  // تنظيف التسميات للعناوين فقط (الوصف والفصول يحتفظان بالتسمية الكاملة)
  let cleanTitleLabelAr = titleLabelAr(labelAr);
  let cleanTitleLabelEn = titleLabelEn(labelEn);

  if (cleanTitleLabelEn === 'Ambient' && presetDef && presetDef.labelEn) {
    cleanTitleLabelEn = titleLabelEn(presetDef.labelEn);
  }

  // تعديل التسمية بالعنوان حسب الشدة للمطر والنار فقط (تُتجاهل مع evolvingNight لأن الشدة متغيرة)
  if (!evolvingNight && INTENSITY_PRESETS.has(presetId)) {
    if (intensity === 'heavy') {
      cleanTitleLabelAr = `${cleanTitleLabelAr} غزير`;
      cleanTitleLabelEn = `Heavy ${cleanTitleLabelEn}`;
    } else if (intensity === 'light') {
      cleanTitleLabelAr = `${cleanTitleLabelAr} خفيف`;
      cleanTitleLabelEn = `Light ${cleanTitleLabelEn}`;
    }
  }

  const isDecor = isDecorPreset(presetId);
  const isDecorActive = (safeOpts.isDecor === true) || (isDecor && !hasBlackScreen);

  // الأصوات
  const soundLabels = Array.isArray(safeOpts.soundLabels)
    ? safeOpts.soundLabels.filter(s => typeof s === 'string' && s.trim())
    : [];
  const soundLabelsEn = Array.isArray(safeOpts.soundLabelsEn)
    ? safeOpts.soundLabelsEn.filter(s => typeof s === 'string' && s.trim())
    : [];
  const soundFromFiles = Boolean(safeOpts.soundFromFiles);
  const realRecordingCount = Number(safeOpts.realRecordingCount) || 0;
  const generatedCount = Number(safeOpts.generatedCount) || 0;
  const realFootage = Boolean(safeOpts.realFootage);

  const soundOrigin = safeOpts.soundOrigin || soundOriginKind(safeOpts);

  // العناوين
  const titleVariantsAr = [seedIndex, (seedIndex + 1) % 4, (seedIndex + 2) % 4].map(sIdx =>
    buildTitle({
      label: cleanTitleLabelAr,
      durationStr: durAr,
      isArabic: true,
      hasBlackScreen,
      seedIndex: sIdx,
      isDecor: isDecorActive,
      purpose,
      presetId,
      sound: safeOpts.sound,
      recipes: safeOpts.recipes,
      files: safeOpts.files,
      soundLabelsEn,
      featWinningTitles: safeOpts.featWinningTitles,
    })
  );

  const titleVariantsEn = [seedIndex, (seedIndex + 1) % 4, (seedIndex + 2) % 4].map(sIdx =>
    buildTitle({
      label: cleanTitleLabelEn,
      durationStr: durEn,
      isArabic: false,
      hasBlackScreen,
      seedIndex: sIdx,
      isDecor: isDecorActive,
      purpose,
      presetId,
      sound: safeOpts.sound,
      recipes: safeOpts.recipes,
      files: safeOpts.files,
      soundLabelsEn,
      featWinningTitles: safeOpts.featWinningTitles,
    })
  );

  if (smartSleep) {
    const sleepSuffixAr = ' | يخفّ بعد ما تغفى';
    if (titleVariantsAr.length > 0 && titleVariantsAr[0].length + sleepSuffixAr.length <= 100) {
      titleVariantsAr[0] += sleepSuffixAr;
    }
    const sleepSuffixEn = ' | Fades After You Fall Asleep';
    if (titleVariantsEn.length > 0 && titleVariantsEn[0].length + sleepSuffixEn.length <= 100) {
      titleVariantsEn[0] += sleepSuffixEn;
    }
  }

  if (stereo3d) {
    const stereoSuffixAr = ' | 3D للسماعات';
    if (titleVariantsAr.length > 1 && titleVariantsAr[1].length + stereoSuffixAr.length <= 100) {
      titleVariantsAr[1] += stereoSuffixAr;
    }
    const stereoSuffixEn = ' | 3D Headphones';
    if (titleVariantsEn.length > 1 && titleVariantsEn[1].length + stereoSuffixEn.length <= 100) {
      titleVariantsEn[1] += stereoSuffixEn;
    }
  }

  if (noMidroll) {
    const noMidrollSuffixAr = ' | بدون إعلانات بالنص';
    for (let i = 0; i < titleVariantsAr.length; i++) {
      if (titleVariantsAr[i].length + noMidrollSuffixAr.length <= 100) {
        titleVariantsAr[i] += noMidrollSuffixAr;
      }
    }
    const noMidrollSuffixEn = ' | No Mid-roll Ads';
    for (let i = 0; i < titleVariantsEn.length; i++) {
      if (titleVariantsEn[i].length + noMidrollSuffixEn.length <= 100) {
        titleVariantsEn[i] += noMidrollSuffixEn;
      }
    }
  }

  const titleAr = titleVariantsAr[0];
  const titleEn = titleVariantsEn[0];

  // الكلمات المفتاحية
  const extraTagsAr = stereo3d ? ['صوت ثلاثي الأبعاد', '3d sound', 'headphones'] : [];
  const extraTagsEn = stereo3d ? ['3d sound', 'headphones', '3d audio'] : [];

  let tagsAr;
  let tagsEn;
  let hashtagsAr;
  let hashtagsEn;

  if (isFocus) {
    // تصفية الكلمات المفتاحية لإزالة النوم والموسيقى (ما عدا No Music)
    const filterFocusTags = (list) => (list || []).filter(t => {
      const lower = String(t).toLowerCase();
      if (/sleep|نوم|sleeping|تنويم/i.test(lower)) return false;
      if (/\bmusic\b/i.test(lower) && !/\bno\s+music\b/i.test(lower)) return false;
      return true;
    });

    const themeTagsEnFocus = filterFocusTags(theme.tagsEn);
    const themeTagsArFocus = filterFocusTags(theme.tagsAr);

    tagsEn = buildTags(themeTagsEnFocus, [...extraTagsEn, ...GENERIC_TAGS_EN_FOCUS])
      .filter(t => !/\bmusic\b/i.test(t) || /\bno\s+music\b/i.test(t));
    tagsAr = buildTags(themeTagsArFocus, [...extraTagsAr, ...GENERIC_TAGS_AR_FOCUS]);

    const extraHashAr = stereo3d ? ['#صوت_ثلاثي_الأبعاد'] : [];
    const extraHashEn = stereo3d ? ['#3dSound'] : [];

    hashtagsAr = [...FOCUS_HASHTAGS_AR, ...extraHashAr]
      .filter((h, i, arr) => arr.indexOf(h) === i)
      .slice(0, 10);
    hashtagsEn = [...FOCUS_HASHTAGS_EN, ...extraHashEn]
      .filter((h, i, arr) => arr.indexOf(h) === i)
      .slice(0, 10);
  } else {
    tagsAr = buildTags(theme.tagsAr, [...extraTagsAr, ...GENERIC_TAGS_AR]);
    tagsEn = buildTags(theme.tagsEn, [...extraTagsEn, ...GENERIC_TAGS_EN]);

    const extraHashAr = stereo3d ? ['#صوت_ثلاثي_الأبعاد'] : [];
    const extraHashEn = stereo3d ? ['#3dSound', '#Headphones'] : [];

    hashtagsAr = [NO_MUSIC_HASHTAG_AR, ...extraHashAr, ...(theme.hashtagsAr || [])]
      .filter((h, i, arr) => arr.indexOf(h) === i)
      .slice(0, 10);
    hashtagsEn = [NO_MUSIC_HASHTAG_EN, ...extraHashEn, ...(theme.hashtagsEn || [])]
      .filter((h, i, arr) => arr.indexOf(h) === i)
      .slice(0, 10);
  }

  // الأوصاف
  const descAr = buildDescriptionAr({
    label: labelAr,
    durationStr: durAr,
    soundLabels,
    soundFromFiles,
    hashtags: hashtagsAr,
    hasBlackScreen,
    blackScreenAfterSeconds: blackScreenSeconds,
    isNoiseOrBaby,
    isDecor: isDecorActive,
    presetId,
    realFootage,
    smartSleep,
    stereo3d,
    evolvingNight,
    visualGrade,
    soundOrigin,
    realRecordingCount,
    generatedCount,
    sound: safeOpts.sound,
    libraryReplaced: safeOpts.libraryReplaced,
    realRecordings: safeOpts.realRecordings,
    purpose,
  });

  const descEn = buildDescriptionEn({
    variantSeed: safeOpts.seed,
    label: labelEn,
    durationStr: durEn,
    soundLabelsEn,
    soundFromFiles,
    hashtags: hashtagsEn,
    hasBlackScreen,
    blackScreenAfterSeconds: blackScreenSeconds,
    isNoiseOrBaby,
    isDecor: isDecorActive,
    presetId,
    realFootage,
    smartSleep,
    stereo3d,
    evolvingNight,
    visualGrade,
    soundOrigin,
    realRecordingCount,
    generatedCount,
    sound: safeOpts.sound,
    libraryReplaced: safeOpts.libraryReplaced,
    realRecordings: safeOpts.realRecordings,
    purpose,
  });

  // النصائح
  const tipsAr = buildTipsAr({ soundFromFiles, presetId, realRecordingCount, generatedCount, noMidroll, soundOrigin });
  const tipsEn = buildTipsEn({ soundFromFiles, presetId, realRecordingCount, generatedCount, noMidroll, soundOrigin });

  return {
    purpose,
    ar: {
      title: titleAr,
      titleVariants: titleVariantsAr,
      description: descAr,
      tags: tagsAr,
      hashtags: hashtagsAr,
      tips: tipsAr,
    },
    en: {
      title: titleEn,
      titleVariants: titleVariantsEn,
      description: descEn,
      tags: tagsEn,
      hashtags: hashtagsEn,
      tips: tipsEn,
    },
  };
}

/**
 * يحول كائن بيانات النشر إلى نص عادي موحد يحتوي على كلا اللغتين مع أقسامهما وعناوينهما.
 * @param {object} meta
 * @returns {string}
 */
function formatMetadataText(meta) {
  const safeMeta = (meta && typeof meta === 'object') ? meta : {};
  const fallback = (!safeMeta.ar || !safeMeta.en) ? buildAmbientMetadata({}) : null;
  const ar = safeMeta.ar || fallback.ar;
  const en = safeMeta.en || fallback.en;

  const arVariants = Array.isArray(ar.titleVariants) && ar.titleVariants.length > 0
    ? ar.titleVariants
    : (ar.title ? [ar.title] : []);
  const arTitleVariantsLines = arVariants.length > 0
    ? [
        '',
        'عناوين للاختبار (Test & Compare):',
        ...arVariants.map((t, idx) => `${idx + 1}. ${t}`),
      ]
    : [];

  const arSection = [
    '=== العربية ===',
    '',
    'العنوان:',
    ar.title || '',
    ...arTitleVariantsLines,
    '',
    'الوصف:',
    ar.description || '',
    '',
    'الكلمات المفتاحية:',
    Array.isArray(ar.tags) ? ar.tags.join(', ') : '',
    '',
    'الهاشتاغات:',
    Array.isArray(ar.hashtags) ? ar.hashtags.join(' ') : '',
    '',
    'نصائح النشر:',
    ...(Array.isArray(ar.tips) ? ar.tips.map(t => `- ${t}`) : []),
  ].join('\n');

  const enVariants = Array.isArray(en.titleVariants) && en.titleVariants.length > 0
    ? en.titleVariants
    : (en.title ? [en.title] : []);
  const enTitleVariantsLines = enVariants.length > 0
    ? [
        '',
        'Titles to test (Test & Compare):',
        ...enVariants.map((t, idx) => `${idx + 1}. ${t}`),
      ]
    : [];

  const enSection = [
    '=== English ===',
    '',
    'Title:',
    en.title || '',
    ...enTitleVariantsLines,
    '',
    'Description:',
    en.description || '',
    '',
    'Tags:',
    Array.isArray(en.tags) ? en.tags.join(', ') : '',
    '',
    'Hashtags:',
    Array.isArray(en.hashtags) ? en.hashtags.join(' ') : '',
    '',
    'Publishing tips:',
    ...(Array.isArray(en.tips) ? en.tips.map(t => `- ${t}`) : []),
  ].join('\n');

  return arSection + '\n\n' + enSection;
}

module.exports = {
  DESC_VARIANTS,
  pickVariant,
  YT_MAX_SECONDS,
  THEMES,
  isBabyPreset,
  formatDurationAr,
  formatDurationEn,
  buildAmbientMetadata,
  formatMetadataText,
  NO_MUSIC_HASHTAG_AR,
  NO_MUSIC_HASHTAG_EN,
  formatTitle,
  formatTimestamp,
  titleLabelAr,
  titleLabelEn,
  buildDescriptionAr,
  buildDescriptionEn,
  soundOriginKind,
  buildTitle,
  NOISE_TITLES,
};
