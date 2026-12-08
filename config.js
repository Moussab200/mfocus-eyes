// مصدر واحد لكل القيود والإعدادات — نفس مبدأ app-studio: مكان واحد يبني القواعد
// بدل ما تتكرر بكل ملف وتنحرف عن بعضها مع الوقت.

// ═══ لغة المحتوى ═══
// البرنامج بيولّد فيديوهات عربية أو إنجليزية بنفس الخط الإنتاجي بالضبط. اللغة بتختار:
// التصنيفات، صوت التعليق، لغة سكربت Gemini، بنك الحقائق المحلي، وقواعد فحص الاحتفاظ.
// **ما في ولا نص ظاهر للمستخدم مكتوب داخل المنطق** — كله بيمرق من الجداول هون، وهاد يلي
// بيخلّي إضافة لغة تالتة مستقبلاً تعديل بيانات مو تعديل كود.
const LANGUAGE = 'ar'; // الافتراضي — المستخدم بيغيّرها من الإعدادات (بتنحفظ بـprefs.json)
const LANGUAGE_OPTIONS = [
  { value: 'ar', label: 'العربية' },
  { value: 'en', label: 'English' },
];
const NICHE = 'أخبار ومعلومات ترند عامة، آمنة ومحايدة'; // نوع المحتوى الافتراضي

// تصنيفات جاهزة يختار منها المستخدم بالواجهة — كل وحدة بتتحوّل مباشرة لفئة البحث بـtrend.js.
// أي تصنيف جديد لازم يضل عام/محايد بطبيعته (سياسة الحلال بتُفرض بعده بـHALAL_RULES على أي حال).
const NICHE_OPTIONS = [
  { value: 'أخبار ومعلومات ترند عامة، آمنة ومحايدة', label: 'أخبار ومعلومات عامة' },
  { value: 'تقنية وذكاء اصطناعي، آخر التطورات', label: 'تقنية وذكاء اصطناعي' },
  { value: 'صحة ونمط حياة، نصائح مبنية على علم', label: 'صحة ونمط حياة' },
  { value: 'تاريخ وحضارات، حقائق وأحداث تاريخية', label: 'تاريخ وحضارات' },
  { value: 'اقتصاد ومال عام (بدون توصيات استثمارية)', label: 'اقتصاد ومال' },
  { value: 'علوم وفضاء، اكتشافات حديثة', label: 'علوم وفضاء' },
  { value: 'تحفيز وتطوير الذات، نصائح عملية', label: 'تحفيز وتطوير الذات' },
  // إضافات تستهدف فجوة محتوى إسلامي عالي الجودة موثّقة بالبحث — كلها وقائع/قصص قابلة للتحقق من
  // بحث Gemini، صراحة **بدون فتوى أو تفسير ديني شخصي** (رأي شرعي يحتاج مرجعية حقيقية مو نموذج لغوي)
  { value: 'قصص وحكم إسلامية من التاريخ، وقائع موثقة بدون فتوى أو رأي ديني شخصي', label: 'قصص وحكم إسلامية' },
  { value: 'شخصيات ومخترعون وعلماء مسلمون عبر التاريخ، إنجازاتهم الموثقة', label: 'شخصيات ومخترعون مسلمون' },
  { value: 'أخلاق وسلوك إسلامي بالحياة اليومية، أمثلة عملية بدون فتوى', label: 'أخلاق وسلوك يومي' },
  { value: 'نمط حياة حلال: مال وغذاء وأسرة، نصائح عملية بدون توصيات استثمارية', label: 'نمط حياة حلال' },
];

// نفس التصنيفات بالإنجليزي — القيم بتروح لـGemini كوصف فئة البحث، فلازم تكون جملة وصفية
// مو كلمة وحدة. نفس الترتيب والمعنى تماماً متل العربي عشان تبديل اللغة ما يغيّر اختيار المستخدم.
const NICHE_OPTIONS_EN = [
  { value: 'general trending news and safe neutral facts', label: 'General news & facts' },
  { value: 'technology and artificial intelligence, latest developments', label: 'Tech & AI' },
  { value: 'health and lifestyle, science-based tips', label: 'Health & lifestyle' },
  { value: 'history and civilizations, documented facts and events', label: 'History' },
  { value: 'general economics and money (no investment advice)', label: 'Economy & money' },
  { value: 'science and space, recent discoveries', label: 'Science & space' },
  { value: 'motivation and self-development, practical advice', label: 'Motivation' },
  { value: 'Islamic stories and wisdom from history, documented events without religious rulings', label: 'Islamic stories' },
  { value: 'Muslim scientists and inventors throughout history, their documented achievements', label: 'Muslim scientists' },
  { value: 'Islamic ethics and conduct in daily life, practical examples without religious rulings', label: 'Ethics & conduct' },
  { value: 'halal lifestyle: money, food and family, practical tips without investment advice', label: 'Halal lifestyle' },
];

// قوالب فيديوهات الأمبيانت الطويلة (لووب هادئ من لقطات طبيعة مع صوت مركب يطابق المشهد) — كلمات
// البحث هون مُراجَعة يدوياً مسبقاً (نفس فلسفة visual بـlocalContent.js)، مو مولّدة لحظياً.
const AMBIENT_PRESETS = [
  {
    id: 'fireplace',
    label: 'مدفأة كلاسيكية',
    labelEn: 'Classic fireplace',
    decor: true,
    defaultBlackScreen: false,
    evolvingDefault: true,
    sounds: ['fire_home'],
    keywords: [
      'cozy fireplace with logs burning calmly',
      'fireplace hearth logs embers glowing',
      'wood burning fireplace living room fire',
    ],
    sceneMust: 'a burning fire in a fireplace, indoors',
  },
  {
    id: 'campfire',
    label: 'نار مخيم بالخارج',
    labelEn: 'Outdoor campfire',
    decor: true,
    defaultBlackScreen: false,
    evolvingDefault: true,
    sounds: ['fire_camp', 'wind'],
    keywords: [
      'campfire burning wood logs night camping',
      'campfire logs glowing embers outdoors',
      'calm campfire burning logs night',
    ],
    sceneMust: 'a campfire burning outdoors',
  },
  {
    id: 'rain',
    label: 'مطر على نافذة',
    labelEn: 'Rain on a window',
    evolvingDefault: true,
    sounds: ['rain_window'],
    keywords: [
      'rain drops window glass close up',
      'heavy rain falling window pane blurred background',
      'raindrops sliding down glass window night',
    ],
    sceneMust: 'rain falling, or raindrops on a window or surface',
  },
  {
    id: 'ocean',
    label: 'بحر ليلي هادئ',
    labelEn: 'Calm night sea',
    sounds: ['waves', 'wind'],
    keywords: [
      'ocean waves night moonlight slow motion',
      'calm sea waves aerial night',
      'dark ocean horizon night stars',
    ],
    sceneMust: 'ocean or sea waves',
  },
  {
    id: 'forest_stream',
    label: 'جدول بالغابة',
    labelEn: 'Forest stream',
    sounds: ['stream', 'wind'],
    keywords: [
      'forest stream flowing over rocks',
      'small river forest sunlight dappled',
      'creek water flowing stones close up',
    ],
    sceneMust: 'a forest or a flowing stream',
  },
  {
    id: 'candle',
    label: 'شمعة بغرفة مظلمة',
    labelEn: 'Candle in a dark room',
    decor: true,
    defaultBlackScreen: false,
    sounds: ['candle_room'],
    keywords: [
      'candle flame dark room close up',
      'lit candle flickering dark background',
      'candlelight glow macro shot',
    ],
    sceneMust: 'a lit candle flame',
  },
  {
    id: 'home_fireplace',
    label: 'مدفأة بيت دافي',
    labelEn: 'Cozy home fireplace',
    decor: true,
    defaultBlackScreen: false,
    evolvingDefault: true,
    sounds: ['fire_home', 'wind'],
    curatedPexelsIds: ['11751758', '946600'],
    keywords: [
      'cozy living room with fireplace burning',
      'fireplace mantel room interior warm light',
      'cabin interior fireplace fire cozy',
    ],
    sceneMust: 'a cozy living room interior with a burning fireplace, room and mantel visible, no people',
  },
  {
    id: 'rainy_forest',
    label: 'غابة ممطرة',
    labelEn: 'Rainy forest',
    evolvingDefault: true,
    sounds: ['rain_forest', 'wind'],
    keywords: [
      'rain falling in forest trees',
      'raindrops on green leaves close up',
      'misty rainy woodland nature',
    ],
    sceneMust: 'a forest in the rain',
  },
  {
    id: 'ramadan_night',
    label: 'ليالي رمضان',
    labelEn: 'Ramadan nights',
    sounds: ['wind', 'candle_room'],
    keywords: [
      'ramadan lantern glowing night close up',
      'crescent moon night sky stars',
      'arabic lantern candle light dark background',
    ],
    sceneMust: 'a night scene with lanterns, a crescent moon, or a mosque exterior (no people)',
  },
  {
    id: 'desert_night',
    label: 'ليل الصحراء والنجوم',
    labelEn: 'Desert night under the stars',
    sounds: ['wind'],
    keywords: [
      'night desert dunes stars',
      'night sky milky way desert',
      'night starry sky over sand dunes',
    ],
    sceneMust: 'a night sky over desert, dunes, or open wilderness (it must be night, no statues or sculptures)',
  },
  {
    id: 'tent_rain',
    label: 'مطر على خيمة',
    labelEn: 'Rain on a tent',
    evolvingDefault: true,
    sounds: ['rain_window', 'wind'],
    keywords: [
      'tent rain drops',
      'tent camping rain',
      'tent in the rain at night',
    ],
    sceneMust: 'a tent or a camping scene (not a car interior, not a city street)',
  },
  {
    id: 'oasis_night',
    label: 'واحة ونخيل بالليل',
    labelEn: 'Desert oasis palms at night',
    sounds: ['wind', 'stream'],
    keywords: [
      'night palm trees moon',
      'night palm tree silhouette sky',
      'night desert oasis palms',
    ],
    sceneMust: 'palm trees at night or dusk (it must not be bright daytime)',
  },
  {
    id: 'damascus_rain',
    label: 'حارة شامية قديمة بالمطر',
    labelEn: 'Old Damascus courtyard in the rain',
    evolvingDefault: true,
    sounds: ['rain_window', 'stream'],
    keywords: [
      'old stone courtyard fountain rain',
      'traditional arabic house courtyard',
      'stone fountain water close up',
    ],
    sceneMust: 'a fountain, old stone architecture, a traditional courtyard, or rain on stone',
  },
  {
    id: 'brown_noise',
    label: 'ضوضاء بنية للنوم العميق',
    labelEn: 'Brown noise for deep sleep',
    sounds: ['brown_noise'],
    keywords: [
      'night sky stars timelapse',
      'dark calm ocean night',
      'moon clouds night sky',
    ],
    sceneMust: 'a calm dark night sky, moon, or dark calm water',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'deep_brown_noise',
    label: 'ضوضاء بنية ثقيلة',
    labelEn: 'Weighted Brown Noise for Deep Sleep',
    sounds: ['deep_brown'],
    keywords: [
      'night sky stars timelapse',
      'dark calm ocean night',
      'moon clouds night sky',
    ],
    sceneMust: 'a calm dark night sky, moon, or dark calm water',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'rain_brown_noise',
    label: 'مطر مع ضوضاء بنية',
    labelEn: 'Rain & Brown Noise for Deep Sleep',
    sounds: ['rain_window', 'brown_noise'],
    keywords: [
      'rain on window night dark',
      'rain drops glass night',
      'dark rainy window',
    ],
    sceneMust: 'rain on a window or dark rainy night',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'white_noise',
    label: 'ضوضاء بيضاء للنوم والتركيز',
    labelEn: 'White noise for sleep and focus',
    sounds: ['white_noise'],
    keywords: [
      'night sky stars timelapse',
      'dark calm ocean night',
      'moon clouds night sky',
    ],
    sceneMust: 'a calm dark night sky, moon, or dark calm water',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'pink_noise',
    label: 'ضوضاء وردية للنوم',
    labelEn: 'Pink noise for sleep',
    sounds: ['pink_noise'],
    keywords: [
      'night sky stars timelapse',
      'dark calm ocean night',
      'moon clouds night sky',
    ],
    sceneMust: 'a calm dark night sky, moon, or dark calm water',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'baby_sleep',
    label: 'نوم الأطفال بدون موسيقى',
    labelEn: 'Baby sleep sounds, no music',
    sounds: ['pink_noise', 'heartbeat'],
    keywords: [
      'night sky stars moon',
      'soft clouds night sky',
      'starry night sky',
    ],
    sceneMust: 'a calm night sky with stars, moon, or soft clouds',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'green_noise',
    label: 'ضوضاء خضراء للنوم الهادئ',
    labelEn: 'Green noise for calm sleep',
    sounds: ['green_noise'],
    keywords: [
      'night sky stars timelapse',
      'dark calm ocean night',
      'moon clouds night sky',
    ],
    sceneMust: 'a calm dark night sky, moon, or dark calm water',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'fan_noise',
    label: 'صوت مروحة للنوم',
    labelEn: 'Fan noise for sleeping',
    sounds: ['fan'],
    keywords: [
      'night sky stars timelapse',
      'dark calm ocean night',
      'moon clouds night sky',
    ],
    sceneMust: 'a calm dark night sky, moon, or dark calm water',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'ac_noise',
    label: 'صوت مكيّف للنوم',
    labelEn: 'Air Conditioner White Noise for Sleep',
    sounds: ['ac'],
    keywords: [
      'night sky stars timelapse',
      'dark calm ocean night',
      'moon clouds night sky',
    ],
    sceneMust: 'a calm dark night sky, moon, or dark calm water',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'heater_fan',
    label: 'صوت دفاية بمروحة للنوم',
    labelEn: 'Heater Fan White Noise for Sleep',
    sounds: ['heater'],
    keywords: [
      'night sky stars timelapse',
      'dark calm ocean night',
      'moon clouds night sky',
    ],
    sceneMust: 'a calm dark night sky, moon, or dark calm water',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'airplane_cabin',
    label: 'هدير الطائرة للنوم',
    labelEn: 'Airplane cabin white noise',
    sounds: ['airplane'],
    keywords: [
      'airplane window clouds',
      'view from airplane window night',
      'clouds from above sunset',
    ],
    sceneMust: 'a view of clouds or sky from an airplane window (no people, no cabin interior crowd)',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'thunderstorm',
    label: 'مطر ورعد للنوم',
    labelEn: 'Thunderstorm and rain for sleep',
    evolvingDefault: true,
    sounds: ['rain_window', 'thunder'],
    keywords: [
      'rain storm window night',
      'thunderstorm lightning night sky',
      'heavy rain night',
    ],
    sceneMust: 'rain or a storm at night, lightning, or rain on a window',
    defaultBlackScreen: true,
  },
  {
    id: 'womb_baby',
    label: 'أصوات رحم الأم لنوم الرضيع',
    labelEn: 'Womb sounds for baby sleep',
    sounds: ['womb', 'heartbeat'],
    keywords: [
      'night sky stars moon',
      'soft clouds night sky',
      'starry night sky',
    ],
    sceneMust: 'a calm night sky with stars, moon, or soft clouds',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'cozy_window_rain',
    label: 'شباك ماطر بغرفة دافئة',
    labelEn: 'Rainy window in a cozy room',
    evolvingDefault: true,
    sounds: ['rain_window'],
    keywords: [
      'rain on window cozy room',
      'rainy window night warm light',
      'rain drops window interior evening',
    ],
    sceneMust: 'rain on a window seen from a warm cozy indoor room at evening or night (no people)',
  },
  {
    id: 'heavy_rain_roof',
    label: 'مطر غزير على السقف',
    labelEn: 'Heavy rain on roof',
    evolvingDefault: true,
    sounds: ['heavy_rain'],
    keywords: [
      'heavy rain roof glass raindrops night',
      'rain falling on tin roof cozy',
      'rain drops on skylight window roof',
    ],
    sceneMust: 'rain falling on a roof, skylight, or outdoor rain on a roof surface (no people)',
  },
  {
    id: 'rain_in_car',
    label: 'مطر داخل السيارة',
    labelEn: 'Rain inside car',
    evolvingDefault: true,
    sounds: ['rain_car'],
    keywords: [
      'rain drops on car windshield night',
      'rain outside car window cozy night',
      'rain falling on car glass bokeh lights',
    ],
    sceneMust: 'rain on a car windshield or car window seen from inside (no people)',
  },
  {
    id: 'waterfall_sleep',
    label: 'شلال طبيعي للنوم',
    labelEn: 'Waterfall for sleep',
    evolvingDefault: true,
    sounds: ['waterfall'],
    keywords: [
      'calm waterfall flowing nature slow motion',
      'gentle waterfall rocks forest green',
      'scenic waterfall misty nature stream',
    ],
    sceneMust: 'a natural waterfall flowing over rocks or forest landscape (no people)',
  },
  {
    id: 'river_sleep',
    label: 'نهر هادئ للنوم',
    labelEn: 'Peaceful river for sleep',
    evolvingDefault: true,
    sounds: ['river'],
    keywords: [
      'calm river flowing water nature sunlight',
      'peaceful river water trees sunset',
      'clear river flowing nature landscape',
    ],
    sceneMust: 'a calm river flowing through a natural landscape (no people)',
  },
  {
    id: 'blizzard_cabin',
    label: 'عاصفة ثلجية وكوخ دافئ',
    labelEn: 'Blizzard outside cozy cabin',
    decor: true,
    defaultBlackScreen: false,
    evolvingDefault: true,
    sounds: ['blizzard', 'fire_home'],
    keywords: [
      'snow blizzard cabin winter snow falling night',
      'cozy cabin window snow storm winter',
      'snowstorm blizzard forest cabin night',
    ],
    sceneMust: 'a winter snow storm or blizzard outside a cabin, snow falling, or snowy cabin window (no people)',
  },
  {
    id: 'summer_night_crickets',
    label: 'صراصير ليل صيفي',
    labelEn: 'Summer night crickets',
    sounds: ['night_crickets'],
    keywords: [
      'summer night starry sky meadow',
      'night landscape stars moon calm field',
      'dark summer night nature trees stars',
    ],
    sceneMust: 'a summer night landscape, starry sky, meadow, or calm nature at night (no people)',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'washing_machine',
    label: 'صوت غسالة لنوم الأطفال',
    labelEn: 'Washing machine sound for baby sleep',
    sounds: ['washing_machine'],
    keywords: [
      'night sky stars moon',
      'soft clouds night sky',
      'starry night sky',
    ],
    sceneMust: 'a calm night sky with stars, moon, or soft clouds',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'dryer_sound',
    label: 'صوت مجفف الملابس لنوم الأطفال',
    labelEn: 'Clothes dryer sound for baby sleep',
    sounds: ['dryer'],
    keywords: [
      'night sky stars moon',
      'soft clouds night sky',
      'starry night sky',
    ],
    sceneMust: 'a calm night sky with stars, moon, or soft clouds',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
  {
    id: 'shower_sound',
    label: 'صوت دش الاستحمام للنوم',
    labelEn: 'Shower sound for sleeping',
    sounds: ['shower'],
    keywords: [
      'water drops glass surface bathroom',
      'running water drops close up calm',
      'water ripples calm dark reflection',
    ],
    sceneMust: 'running water, water drops on glass, or calm water surface (no people)',
    defaultBlackScreen: true,
    smartSleepDefault: true,
  },
];

// سقف افتراضي لمدة فيديو الأمبيانت الطويل (ساعات) — رقم قابل للتعديل هون فقط، مو صلب بالكود
const AMBIENT_MAX_HOURS = 12;
// مستوى جهارة الصوت المتكامل المستهدف لفيديوهات الأمبيانت بوحدة LUFS
const AMBIENT_TARGET_LUFS = -18;
// مستوى الجهارة الافتراضي المفترض للملفات الصوتية التي يتعذر قياسها بوحدة LUFS
const AMBIENT_DEFAULT_FILE_LUFS = -20;
// سلسلة فلاتر تلميع الصوت (Audio Polish EQ chain) لتنعيم الخشونة وإبراز الدفء واتساع الاستريو
const AMBIENT_POLISH_FILTER = 'highpass=f=25,equalizer=f=180:t=q:w=0.9:g=2,equalizer=f=3500:t=q:w=1.2:g=-1.5,highshelf=f=8000:g=-4,lowpass=f=14000,stereotools=slev=1.25';
// معرّفات أصوات الضوضاء الملونة النقية المستثناة من التلميع حتى لا يتشوه طيفها الترددي
const AMBIENT_POLISH_SKIP_IDS = [
  'white_noise',
  'pink_noise',
  'brown_noise',
  'deep_brown',
  'deep_brown_noise',
  'green_noise',
];

// أصوات التعليق — Microsoft Edge Read Aloud (مجاني، بدون مفتاح). كل الأصوات هون **مُختبرة حياً**
// (تأكدنا من وجودها الفعلي عبر MsEdgeTTS().getVoices() قبل إضافتها) — رجالية فقط، اتساقاً مع
// نفس قيد "صفر نساء" المطبّق على المرئيات. القائمة الكاملة أوسع من هيك لو حابب تضيف صوت تاني.
//
// ترتيب الأصوات مبني على اختبار نطق فصحى فعلي لجملة اختبارية (فيها ظ ض ق ث) قُيّمت مرتين؛
// تصدر حامد (ar-SA) الأوضح بالمرتين، بينما رُصد أثر لهجة لدى ليث (ar-SY) وهادي (ar-TN فاستُبعد).
// تقييم النطق بالنموذج تذبذب لبقية الأصوات فالترتيب تقريبي، والمعاينة بالأذن هي الحكم النهائي.
//
// ملاحظة مهمة: **نص السكربت نفسه دايماً فصحى مبسّطة** (`script.js`'s prompt، ثابت بغض النظر عن
// الصوت المختار) — الفروقات هون بلكنة القراءة الصوتية بس (شامي/لبناني/إلخ)، مو لهجة النص المكتوب.
const VOICE_OPTIONS = [
  { value: 'ar-SA-HamedNeural', label: 'فصحى — حامد (الأوضح بالاختبار)' },
  { value: 'ar-AE-HamdanNeural', label: 'فصحى — حمدان' },
  { value: 'ar-KW-FahedNeural', label: 'فصحى — فهد' },
  { value: 'ar-EG-ShakirNeural', label: 'فصحى — شاكر' },
  { value: 'ar-QA-MoazNeural', label: 'فصحى — معاذ' },
  { value: 'ar-OM-AbdullahNeural', label: 'فصحى — عبدالله' },
  { value: 'ar-LY-OmarNeural', label: 'فصحى — عمر' },
  { value: 'ar-YE-SalehNeural', label: 'فصحى — صالح' },
  { value: 'ar-JO-TaimNeural', label: 'تيم (أردني)' },
  { value: 'ar-LB-RamiNeural', label: 'رامي (لبناني)' },
  { value: 'ar-SY-LaithNeural', label: 'ليث (شامي — فيه تأثير لهجة)' },
];
const VOICE = VOICE_OPTIONS[0].value; // فصحى — حامد (الأوضح بالاختبار) افتراضياً

// أصوات إنجليزية — **مُتحقَّق من وجودها حياً** عبر MsEdgeTTS().getVoices() قبل الإضافة، تماماً
// متل العربية. رجالية فقط، نفس قيد "صفر نساء" المطبّق على المرئيات والأصوات العربية.
const VOICE_OPTIONS_EN = [
  { value: 'en-US-AndrewNeural', label: 'American (Andrew — warm, natural)' },
  { value: 'en-US-BrianNeural', label: 'American (Brian — casual)' },
  { value: 'en-US-GuyNeural', label: 'American (Guy — news style)' },
  { value: 'en-GB-RyanNeural', label: 'British (Ryan)' },
  { value: 'en-GB-ThomasNeural', label: 'British (Thomas)' },
  { value: 'en-AU-WilliamMultilingualNeural', label: 'Australian (William)' },
];
const VOICE_EN = VOICE_OPTIONS_EN[0].value;

// نمط الترجمة المحروقة (assemble.js): 'sentence' = القديم (جملة كاملة ثابتة، أبيض)، 'word' = مجموعة
// صغيرة من الكلمات بلون واحد ثابت (النمط المسيطر بمحتوى 2026 القصير — بدون أي كود تلوين لكل كلمة،
// صفر سطح أمان إضافي). 'word-highlight' (تلوين كلمة وحدة بالنص) **مو مطبّق قصداً** — خطر عرض حقيقي
// وغير مضمون مع نص عربي RTL، راجع الخطة المعتمدة لتفاصيل القرار.
const CAPTION_MODE = 'word'; // 'sentence' | 'word'
const CAPTION_WORD_GROUP_SIZE = 4; // عدد الكلمات بكل ظهور ترجمة بنمط 'word' — 4 تعطي عبارة قصيرة مقروءة بدل كلمتين مقطوعتين
// سقف حروف المجموعة: مجموعة أطول بتنقسم (كلمة وحدة بتضل لحالها) — ومنفضّل القطع عند فاصلة/نقطة إذا في وحدة جوّها بدل كسر العبارة
const CAPTION_MAX_CHARS = 30;
// فجوة صمت أطول من هيك بين كلمتين = نهاية جملة → مجموعة جديدة (ما منلزق آخر جملة بأول اللي بعدها)
const CAPTION_BREAK_GAP_SECONDS = 0.3;
// تلوين الكلمة المنطوقة حالياً جوّا المجموعة (أصفر، نمط قنوات الحقائق الرائجة) + نبضة تكبير خفيفة أول ما تظهر المجموعة
const CAPTION_ACTIVE_WORD = true;
const CAPTION_ACTIVE_COLOR = 0xFFD60A; // RGB
// تحسين صورة خفيف مرة وحدة على كامل الفيديو قبل الترجمة: حدّة خفيفة + تباين وتشبّع بسيطين للقطات المخزون الباهتة.
// '' يلغيه. لا يغيّر الحجم ولا الإطارات.
const VIDEO_POLISH_FILTER = 'unsharp=5:5:0.75:5:5:0,eq=contrast=1.08:saturation=1.15';
// **مقاس حياً 2026-10-12:** مجموعات الكلمتين بالإنجليزية ضيقة على شاشة الهاتف (Fontsize=95 ما زال صغيراً على الهاتف) — تكبير بـ1.7x ليكون الخط بارزاً ومقروءاً
const CAPTION_LATIN_SCALE = 1.1; // 2026-10-18: الأنماط نفسها كبرت (white 68→150 لأن حروف Dubai العربية صغيرة نسبةً للـem)؛ 1.1×150 = 165 ≈ حرف لاتيني ~60px

// أنماط الترجمة المحروقة الجاهزة (presets) لنمط 'word'.
// أرقام التنسيق هون (Fontsize وMarginV) بمقياس libass PlayResY=HEIGHT، يعني مطابقة تماماً لبكسلات
// الإخراج الحقيقي (1080×1920) — Fontsize=X يعني تقريباً X بكسل ارتفاع حرف حقيقي على الفيديو النهائي.
// **مقاس حياً 2026-09-22:** الرقم القديم (Fontsize=42) طلع على الفيديو الحقيقي حرف بارتفاع ~30px فقط —
// صغير وصعب القراءة، والمستخدم اشتكى بنفسه. البحث بالسوق (Submagic/CapCut/OpusClip) بيتفق على
// 60-75px عند 1080×1920 كحجم مريح لقراءة الترجمة على الموبايل — رفعنا كل الأنماط لهالمدى.
// MarginV=70 كانت كمان قريبة جداً من الحافة السفلية (٣.٦٪ من الارتفاع فقط) وداخل الـ25% السفلية يلي
// أزرار يوتيوب/تيك توك (إعجاب/تعليق/مشاركة) بتغطيها — رفعناها لـ480 (فوق تلك المنطقة تماماً).
// **2026-10-18 (مظهر الشورتس):** الترجمة نزلت عالفيديو الحقيقي حرف لاتيني ~45px بس (خط Dubai حروفه اللاتينية
// صغيرة نسبةً لـFontsize) وقاعدتها عند 75% من الارتفاع. صارت: white أكبر وحدّ أتخن، MarginV=620 (قاعدة النص عند
// ~69% — فوق منطقة واجهة تيك توك/يوتيوب السفلية ~660px)، وMarginL/R=100 مع التفاف ذكي بدل خروج النص من الإطار.
const CAPTION_STYLES = {
  white: 'FontName=Dubai,Fontsize=150,PrimaryColour=&HFFFFFF&,OutlineColour=&H000000&,BorderStyle=1,Outline=9,Shadow=4,MarginV=620,MarginL=100,MarginR=100,Bold=1,Alignment=2',
  clean: 'FontName=Dubai,Fontsize=130,PrimaryColour=&HFFFFFF&,OutlineColour=&H000000&,BorderStyle=1,Outline=7,Shadow=2,MarginV=620,MarginL=100,MarginR=100,Bold=1,Alignment=2',
  gold: 'FontName=Dubai,Fontsize=140,PrimaryColour=&H00D1FF&,OutlineColour=&H000000&,BorderStyle=1,Outline=8,Shadow=2,MarginV=620,MarginL=100,MarginR=100,Bold=1,Alignment=2',
  box: 'FontName=Dubai,Fontsize=130,PrimaryColour=&HFFFFFF&,BackColour=&HA0000000&,BorderStyle=4,Outline=14,Shadow=0,MarginV=620,MarginL=100,MarginR=100,Bold=1,Alignment=2',
  brand: 'FontName=Dubai,Fontsize=140,PrimaryColour=&HFFFFFF&,OutlineColour=&HF08040&,BorderStyle=1,Outline=8,Shadow=2,MarginV=620,MarginL=100,MarginR=100,Bold=1,Alignment=2',
};
const CAPTION_STYLE = 'white'; // النمط الفعّال الافتراضي

/**
 * يرجّع سلسلة force_style للنمط المطلوب، ويرجع للنمط الأبيض 'white' لو الاسم غير معروف أو ناقص.
 * @param {string} [name]
 * @returns {string}
 */
function captionStyleFor(name) {
  return (name && Object.prototype.hasOwnProperty.call(CAPTION_STYLES, name))
    ? CAPTION_STYLES[name]
    : CAPTION_STYLES.white;
}

// ═══ إعدادات ترميز وجودة الفيديو النهائي (assemble.js) ═══
// +faststart بينقل ذرة moov لأول ملف mp4 بدل آخره — بدونها المشغل أو المتصفح لازم يحمّل كامل
// الملف قبل ما يقدر يبدأ التشغيل. بالبث المباشر وشبكات التواصل، نقله للأول بيخلّي التشغيل فوري
// وبلا أي انتظار، وما في أي سلبية له على جودة الفيديو القصير.
const VIDEO_CRF = 20; // جودة ترميز x264 (من 0 لـ 51) — 20 اختيار متوازن: نقاوة شبه شفافة بالعين وحجم معتدل
const VIDEO_PRESET = 'medium'; // سرعة الترميز مقابل كفاءة الضغط — medium خيار قياسي مستقر
const VIDEO_PROFILE = 'high'; // بروفايل H.264 العالي — أفضل جودة ضغط وتوافق واسع مع الأجهزة الحديثة
const VIDEO_LEVEL = '4.0'; // مستوى التوافق القياسي لدقة 1080x1920 بمعدل 30 إطار/ثانية
const AUDIO_BITRATE = '128k'; // معدل بت الصوت aac — كافي ونقي جداً للتعليق الصوتي
const VIDEO_FPS = 30; // معدل الإطارات بالثانية لفيديوهات الأمبيانت والافتراضي العام
const SHORTS_FPS = 60; // معدل الإطارات بالثانية للفيديوهات القصيرة (60 إطار/ث — مقاس حياً: معظم لقطات Pexels تأتي بـ 50/60 إطار/ث، ومصادر 25/30 تكرر الإطارات بسلاسة)

// ═══ مظهر توقيع الهوية الثابتة (العلامة/الشعار) ═══
// أرقام الحجم والشفافية وهوامش الإطار لتوقيع القناة — منقولة لهون لتكون بمكان واحد بدل سلاسل الفلاتر
const BRAND_LABEL_STYLE = {
  fontSize: 50,
  textOpacity: 1,
  borderWidth: 3,
  borderColorOpacity: 0.7,
  margin: 28,
  textColor: 'white',
  borderColor: 'black',
};

// ═══ العلامة المائية المتنقلة (Roaming Brand Watermark) ═══
// علامة شبه شفافة تقفز بين عدة مواضع داخل الشاشة لمنع قص العلامة وإعادة استخدام الفيديو بدونها
const BRAND_ROAM = {
  enabled: true,
  periodSec: 5,          // عدد الثواني لكل موضع
  textOpacity: 0.75,
  // كل موضع: تعبير x و y لـ drawtext بـ ffmpeg بدون فواصل
  positions: [
    { x: 'w-text_w-28', y: 'h*0.06' },        // أعلى اليمين
    { x: '28', y: 'h*0.40' },                 // وسط اليسار
    { x: '(w-text_w)/2', y: 'h*0.52' },       // في الوسط فوق الترجمة (كانت 0.60 — صارت فوق الترجمة الكبيرة يلي ارتفعت لـ~58-69%)
    { x: 'w-text_w-28', y: 'h*0.30' },        // وسط اليمين الأعلى
  ],
};

// ═══ اتجاه وأبعاد الفيديو (assemble.js و cards.js) ═══
// أبعاد الإخراج المعتمدة: عمودي (تيك توك، ريلز، شورتس)، أفقي (يوتيوب شاشة عريضة)، ومربع (منشورات فيد).
// القيمة الافتراضية 'vertical' عشان ما يتأثر أي مستدعي حالي.
const ORIENTATIONS = {
  vertical: { width: 1080, height: 1920, label: 'عمودي 9:16 (تيك توك، ريلز، شورتس)' },
  horizontal: { width: 1920, height: 1080, label: 'أفقي 16:9 (يوتيوب عريض)' },
  square: { width: 1080, height: 1080, label: 'مربع 1:1 (منشورات فيد)' },
};
const ORIENTATION = 'vertical'; // الافتراضي

/**
 * يرجّع كائن أبعاد الاتجاه المطلوب، وبيرجع للعمودي 'vertical' لو الاسم غير معروف أو ناقص.
 * @param {string|object} [name] اسم الاتجاه أو كائن أبعاد
 * @returns {{ width: number, height: number, label: string }}
 */
function orientationFor(name) {
  if (name && typeof name === 'object' && Number.isInteger(name.width) && Number.isInteger(name.height) && name.width > 0 && name.height > 0) {
    return name;
  }
  return (name && typeof name === 'string' && Object.prototype.hasOwnProperty.call(ORIENTATIONS, name))
    ? ORIENTATIONS[name]
    : ORIENTATIONS.vertical;
}

// أول نشر آلي مفعّل بيصير "private" على يوتيوب افتراضياً (أمان إضافي أول تجربة حقيقية) —
// بدّلها لـ 'public' بنفسك هون بعد ما تتأكد إنه كل شي شغال تمام لكم فيديو.
const YOUTUBE_PRIVACY = 'private'; // private | unlisted | public
// People & Blogs, change if you prefer another category id
const YOUTUBE_LONG_CATEGORY = '22';

// القواعد الملزمة لأي نص يُنتَج (سكربت أو بحث ترند) — نفس القيود المتفق عليها بالخطة.
const HALAL_RULES = `
قواعد صارمة يجب الالتزام بها بدون استثناء بأي نص أو وصف مشهد تنتجه:
1. ممنوع منعاً باتاً أي إشارة أو وصف يقتضي ظهور أو تصوير امرأة أو فتاة بأي مشهد أو صورة — لا بالنص ولا بوصف المرئيات المقترحة. لو الموضوع بطبيعته مرتبط بامرأة معينة (فنانة، سياسية، إلخ)، غطّي الخبر بالنص فقط بدون اقتراح أي صورة/مشهد لها، أو استبعد الموضوع كلياً واختر غيره.
2. ممنوع اقتراح أي موسيقى تصويرية بآلات موسيقية. التعليق الصوتي فقط، أو نشيد بدون آلات إذا لزم.
3. ممنوع أي محتوى فيه قمار، خمر، ربا، فحش، إساءة لدين أو شخص، أو أي موضوع مثير للجدل الديني/الطائفي.
4. المحتوى يجب أن يكون معلومة أو خبر حقيقي مفيد، مو شائعة أو معلومة غير مؤكدة.
5. أي موضوع ديني إسلامي (تاريخ، شخصيات، أخلاق): يقتصر المصدر على الصحابة والسلف الصالح وعلماء أهل السنة والجماعة الكلاسيكيين المعتبرين (مثل ابن تيمية وابن عبد الوهاب) فقط — ممنوع منعاً باتاً ذكر اسم أو رأي أي شيخ أو داعية معاصر (حي)، وممنوع أي نسبة لعالم أو مذهب من خارج أهل السنة والجماعة. لو الحقيقة بحاجة إسناد لشخص لا يقع ضمن هالنطاق، استبعدها واختر حقيقة غيرها.
`.trim();

// نفس القواعد الأربع حرفياً بالإنجليزي — القيود ما بتتغيّر بتغيّر اللغة. أي تعديل على وحدة
// لازم ينعمل على الاثنتين، وإلا بتصير النسخة الإنجليزية أضعف بالحماية من العربية بصمت.
const HALAL_RULES_EN = `
Strict rules you must follow without exception in any text or scene description you produce:
1. Absolutely no reference or description that would require showing or filming a woman or girl in any scene or image — neither in the narration nor in the suggested visuals. If the topic is inherently tied to a specific woman (an artist, a politician, etc.), cover it in text only with no image/scene suggestion of her, or drop the topic entirely and pick another.
2. Never suggest background music with musical instruments. Voice-over only, or instrument-free vocal chant if needed.
3. No content involving gambling, alcohol, usury, obscenity, insults to any religion or person, or any religiously/sectarianly divisive topic.
4. The content must be a real, useful fact or news item — not a rumor or an unverified claim.
5. For any Islamic religious topic (history, figures, ethics): sourcing is limited strictly to the Sahaba (companions), the Salaf al-Salih, and classical Ahl al-Sunnah wal-Jama'ah scholars (e.g. Ibn Taymiyyah, Ibn Abd al-Wahhab) only — never name or attribute a statement/opinion to any contemporary (living) sheikh or preacher, and never attribute anything to a scholar or school outside Ahl al-Sunnah wal-Jama'ah. If a fact would require citing someone outside this scope, drop it and pick a different fact.
`.trim();

// طول سكربت الشورتس لكل لغة (هدف 25-33 ثانية)، على سرعة صوتنا المقاسة مع وقفات الجمل:
// الإنجليزي 2.73 كلمة/ث؛ العربي ar-AE-HamdanNeural بس 1.64 كلمة/ث (79 كلمة = 48.3ث، وقفة ~1ث بعد كل جملة،
// قِسناها 2026-10-19) — فـ65-85 كلمة عربي = 40-52ث. min/max للطلب، checkMin/checkMax لفحص السكربت قبل البناء.
// 2026-10-20: أقصر (هدف 20-28 ث، min/max = طلب السكربت). بحث Quso: مشاهدات الشورتس بتقمّ بين 11-20 ث وبتنزل بعد 30. checkMax ضل واسع للمحتوى المحلي؛ بوابة المدة (≤30 ث) بتقصّر الزيادة
const SCRIPT_WORDS = {
  en: { min: 55, max: 70, checkMin: 50, checkMax: 90, wps: 2.73, hookWords: 'max 8', rehookWords: '12-18', loopWords: 12 },
  ar: { min: 34, max: 44, checkMin: 30, checkMax: 56, wps: 1.64, hookWords: '5-7', rehookWords: '8-12', loopWords: 8 },
};
const scriptWordsFor = lang => SCRIPT_WORDS[normalizeLang(lang)];

/** @returns {'ar'|'en'} لغة صالحة دايماً — أي قيمة غريبة بترجع للعربي (سلوك المشاريع القديمة) */
function normalizeLang(lang) {
  return lang === 'en' ? 'en' : 'ar';
}

// دوال الاختيار: نقطة واحدة لكل مورد مرتبط باللغة. أي مستدعي بيسأل هون بدل ما يعمل
// شرط `lang === 'en' ? x : y` بمكانه — وهيك إضافة لغة تالتة ما بتحتاج تتبّع كل الشروط بالمشروع.
const nicheOptionsFor = lang => (normalizeLang(lang) === 'en' ? NICHE_OPTIONS_EN : NICHE_OPTIONS);
const voiceOptionsFor = lang => (normalizeLang(lang) === 'en' ? VOICE_OPTIONS_EN : VOICE_OPTIONS);
const defaultVoiceFor = lang => (normalizeLang(lang) === 'en' ? VOICE_EN : VOICE);
const defaultNicheFor = lang => nicheOptionsFor(lang)[0].value;
const halalRulesFor = lang => (normalizeLang(lang) === 'en' ? HALAL_RULES_EN : HALAL_RULES);

// نمط إيقاع تقطيع المشاهد: 'virtual' لتقطيع كل لقطة لمشاهد افتراضية خاطفة (2.5-3.5ث) | 'off' للإيقاع الكلاسيكي القديم
const PACING_MODE = 'virtual';

// ثوابت تقريب وتأطير اللقطات الافتراضية (Punch-in) لإحداث كسر نمط بصري واضح
const PUNCH_IN_ZOOM_MIN = 1.22; // أدنى زوم بداية للقطة التقريب (Punch-in)
const PUNCH_IN_ZOOM_MAX = 1.30; // أقصى زوم بداية للقطة التقريب (Punch-in)
const PUNCH_IN_END_EXTRA = 0.04; // نمو تدريجي إضافي للزوم خلال لقطة التقريب
const PUNCH_IN_HEADROOM = 1.45; // تكبير مسبق للأبعاد للحفاظ على حدة لقطة التقريب

// ثوابت ذيل التكرار (Loop Tail): تلاشي ناعم بنهاية الفيديو لأول إطار لتشجيع إعادة المشاهدة
const LOOP_TAIL_SECONDS = 0.35; // مدة تلاشي ذيل التكرار بالثواني (0 يعطّل الميزة)
const LOOP_TAIL_MIN_DURATION = 8; // أدنى مدة للفيديو بالثواني لتطبيق ذيل التكرار

// ثوابت اللقطة الافتتاحية الخاطفة الأكثر جاذبية بصرياً (Striking Cold Open)
const OPENING_SCORE_ENABLED = true; // تفعيل اختيار اللقطة الافتتاحية الأكثر جاذبية بصرياً
const OPENING_WINDOW_SECONDS = 3; // مدة نافذة اللقطة الافتتاحية بالثواني
// عنوان الخطاف الكبير بأول ثانيتين ونص (بديل المربع الصغير القديم): نص عريض بحدّ أسود تخين بالمنطقة الآمنة العلوية،
// يدخل بنبضة تكبير ١١٥٪→١٠٠٪ ويتلاشى. false = يرجع المربع الصغير القديم (drawtext).
const HOOK_HEADLINE = true;
const HOOK_HEADLINE_SECONDS = 2.5;   // مدة الظهور الكاملة قبل التلاشي
const HOOK_HEADLINE_FADE_MS = 300;   // مدة التلاشي بالآخر
const HOOK_HEADLINE_FONTSIZE = 165;  // أكبر حجم (بكسل بمقياس 1920) — بيصغر تلقائياً للعناوين الطويلة
const HOOK_HEADLINE_TOP = 300;       // بُعد أعلى النص عن حافة الشاشة (تحت شريط واجهة المنصّة)
const HOOK_HEADLINE_MAX_WORDS = 6;
// خط العنوان اللاتيني (اسم خط نظام يلقاه libass — مو fontconfig/drawtext). العربي دايماً Dubai.
const HOOK_HEADLINE_FONT_LATIN = 'Segoe UI Black';

// median of per-second mean luma, 0..255; below = clip rejected as too dark
const MIN_CLIP_LUMA = 35;

module.exports = {
  SCRIPT_WORDS, scriptWordsFor,
  LANGUAGE, LANGUAGE_OPTIONS, NICHE, NICHE_OPTIONS, NICHE_OPTIONS_EN,
  HALAL_RULES, HALAL_RULES_EN, VOICE, VOICE_OPTIONS, VOICE_EN, VOICE_OPTIONS_EN,
  YOUTUBE_PRIVACY, YOUTUBE_LONG_CATEGORY, CAPTION_MODE, CAPTION_WORD_GROUP_SIZE,
  CAPTION_LATIN_SCALE, CAPTION_MAX_CHARS, CAPTION_BREAK_GAP_SECONDS, CAPTION_ACTIVE_WORD, CAPTION_ACTIVE_COLOR,
  VIDEO_POLISH_FILTER,
  CAPTION_STYLES, CAPTION_STYLE, captionStyleFor,
  VIDEO_CRF, VIDEO_PRESET, VIDEO_PROFILE, VIDEO_LEVEL, AUDIO_BITRATE, VIDEO_FPS, SHORTS_FPS,
  BRAND_LABEL_STYLE, BRAND_ROAM,
  ORIENTATIONS, ORIENTATION, orientationFor,
  normalizeLang, nicheOptionsFor, voiceOptionsFor, defaultVoiceFor, defaultNicheFor, halalRulesFor,
  AMBIENT_PRESETS, AMBIENT_MAX_HOURS,
  AMBIENT_TARGET_LUFS, AMBIENT_DEFAULT_FILE_LUFS,
  AMBIENT_POLISH_FILTER, AMBIENT_POLISH_SKIP_IDS,
  PACING_MODE,
  PUNCH_IN_ZOOM_MIN, PUNCH_IN_ZOOM_MAX, PUNCH_IN_END_EXTRA, PUNCH_IN_HEADROOM,
  LOOP_TAIL_SECONDS, LOOP_TAIL_MIN_DURATION,
  OPENING_SCORE_ENABLED, OPENING_WINDOW_SECONDS,
  HOOK_HEADLINE, HOOK_HEADLINE_SECONDS, HOOK_HEADLINE_FADE_MS, HOOK_HEADLINE_FONTSIZE, HOOK_HEADLINE_TOP, HOOK_HEADLINE_MAX_WORDS, HOOK_HEADLINE_FONT_LATIN,
  MIN_CLIP_LUMA,
};


