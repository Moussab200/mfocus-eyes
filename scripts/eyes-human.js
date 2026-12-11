'use strict';
// عيون إنسان (قرار المجلس ١١-١٢): نظرتين متل المشاهد، بالصورة والحكي، بلا جيميني.
// نظرة ١: الفيلم كلو ٢ لقطة/ث بحجم 540x960 + الحكي بأوقاتو → ردة فعل مشاهد.
// نظرة ٢: فحص مستقل ٨ لقطات/ث لأول وآخر ٤ ثواني + آخر إطار، بيأكّد أو بيسحب ادعاءات النظرة الأولى.
// Usage: node scripts/eyes-human.js <film.mp4> [--json]
// Model: any vision model through the Codex CLI (`codex exec -i`). EYES_LANE=<lane.ps1> uses a custom lane instead.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const LANE = process.env.EYES_LANE || '';
const FONT = "fontfile='C\\:/Windows/Fonts/arial.ttf'";
const stamp = (w, h) => `scale=${w}:${h},pad=${w}:${h + 40}:0:40:white,` +
  `drawtext=${FONT}:text='%{pts\\:hms}':x=8:y=6:fontsize=28:fontcolor=black`;

function ff(args) { execFileSync('ffmpeg', ['-v', 'error', '-threads', '2', ...args]); }
const list = (dir, re) => fs.readdirSync(dir).filter(f => re.test(f)).sort().map(f => path.join(dir, f));

function evidence(film, dir) {
  const duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'csv=p=0', film], { encoding: 'utf8' }).trim());
  ff(['-i', film, '-vf', `fps=2,${stamp(540, 960)},tile=2x2:padding=6:color=gray`, path.join(dir, 'a%02d.png')]);
  ff(['-i', film, '-vf', `trim=end=4,fps=8,${stamp(270, 480)},tile=4x2:padding=4:color=gray`, path.join(dir, 'b%02d.png')]);
  ff(['-i', film, '-vf', `trim=start=${Math.max(0, duration - 4)},fps=8,${stamp(270, 480)},tile=4x2:padding=4:color=gray`,
    path.join(dir, 'c%02d.png')]);
  ff(['-sseof', '-0.1', '-i', film, '-frames:v', '1', '-vf', 'scale=540:960', path.join(dir, 'd-last.png')]);
  const srt = path.join(dir, 'words.srt');
  spawnSync('node', [path.join(__dirname, 'transcribe.js'), film, '--lang', 'auto', '--format', 'srt', '--out', srt],
    { stdio: 'ignore', windowsHide: true });
  const sec = t => { const [h, m, x] = t.replace(',', '.').split(':'); return (+h * 3600 + +m * 60 + +x).toFixed(2); };
  const words = fs.existsSync(srt) ? fs.readFileSync(srt, 'utf8').replace(/\r/g, '').split(/\n\n+/)
    .map(b => b.match(/(\S+) --> (\S+)\n([\s\S]+)/)).filter(Boolean)
    .map(([, a, b, t]) => `${sec(a)}-${sec(b)} s: ${t.replace(/\n/g, ' ').trim()}`).join('\n') : '';
  return { duration, pass1: list(dir, /^a\d+\.png$/), pass2: [...list(dir, /^[bc]\d+\.png$/), path.join(dir, 'd-last.png')], words };
}

function ask(dir, name, images, prompt) {
  const d = path.join(dir, name);
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'prompt.txt'), prompt);
  fs.writeFileSync(path.join(d, 'images.txt'), images.join('\n'));
  const file = path.join(d, 'out.txt');
  if (!LANE) {
    // default: Codex CLI, images via -i, prompt on stdin, last message saved to out.txt
    spawnSync('codex', ['exec', '--skip-git-repo-check', '-o', file, ...images.flatMap(i => ['-i', i]), '-'],
      { input: prompt, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true,
        shell: process.platform === 'win32', timeout: 40 * 60000 });
  } else {
    if (process.env.EYES_PROVIDER) fs.writeFileSync(path.join(d, 'PROVIDER'), process.env.EYES_PROVIDER);
    fs.writeFileSync(path.join(d, 'KIND'), 'review');
    // long thinking sometimes times out (524): retry with shorter effort
    for (const effort of [null, 'high']) {
      if (effort) fs.writeFileSync(path.join(d, 'EFFORT'), effort);
      spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LANE, '-Dir', d],
        { stdio: 'ignore', windowsHide: true, timeout: 40 * 60000 });
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('{')) break;
    }
  }
  const out = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const a = out.indexOf('{'), b = out.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error(`النموذج ما رجّع جواب (${name}): ${out.slice(0, 300)} (${d})`);
  return JSON.parse(out.slice(a, b + 1));
}

const BRIEF = [
  'This is a vertical YouTube Short (1080x1920) for the channel Mfocus. Required on screen: the channel logo at the top-left',
  'and the site name Mfocusfacts.com somewhere. Captions and pictures must explain the same thing the narrator says.',
  'Each image is a sheet of frames; the time of each frame is printed above it (h:mm:ss.mmm). Read sheets in order, left to right, top to bottom.',
  'Do not run commands or open files other than the attached images. Report only what you see or what the timed words say; say "uncertain" when unsure.',
  'Audio quality, pronunciation and loudness are UNVERIFIED (you only get a machine transcript with times; it can be wrong).',
].join('\n');

function look(film) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eyes-human-'));
  const ev = evidence(film, dir);
  const words = ev.words ? `Narration transcript with times:\n${ev.words}` : 'No narration transcript available.';
  const one = ask(dir, 'pass1', ev.pass1, [BRIEF, `Duration: ${ev.duration.toFixed(2)} s. Sheets: 2 frames per second, phone size.`, words,
    'You are a normal person scrolling Shorts on a phone. Follow the film chronologically. What do you look at first; do the first 2 seconds hook you?',
    'What do you understand? What visibly causes each movement? Where do you get confused or bored? When would you first swipe away?',
    'Do words, captions and pictures explain the same event at the same time? Is any text duplicated, cut off, overlapping, too small or crowded?',
    'Is any drawing cut by the frame edge or covered by text? Is the logo and Mfocusfacts.com there? Does the ending feel complete?',
    'Reply ONLY JSON, Arabic Levantine text inside:',
    'score is 0-10. {"firstLook":"...","story":"2 short lines","problems":[{"seconds":"0-4","severity":"blocking|error|warning","what":"...","evidence":"what exactly you saw/heard"}],"swipeAt":"second or never","keepWatching":"yes|no + why","score":0}',
  ].join('\n'));
  // النظرة التانية بتحكم بس عالادعاءات اللي جوّا شبابيكها (أول وآخر ٤ ثواني)، الباقي بيضل
  const nums = p => String(p.seconds).match(/\d+(\.\d+)?/g)?.map(Number) || [];
  const inWindow = p => !nums(p).length || nums(p).some(t => t <= 4 || t >= ev.duration - 4.5);
  const claims = (one.problems || []).map((p, i) => inWindow(p) ? `${i + 1}. [${p.seconds}] ${p.what}` : '')
    .filter(Boolean).join('\n') || '(none)';
  const two = ask(dir, 'pass2', ev.pass2, [BRIEF, `Duration: ${ev.duration.toFixed(2)} s.`, words,
    'You are an independent inspector. Attached: 8 frames per second strips of the first 4 seconds, then of the last 4 seconds, then the very last frame alone.',
    'Inspect closely: is the opening clear and hooking; any flicker, jump or jerky motion; captions too fast to read or out of sync with the words;',
    'does the ending finish the explanation or cut off (interrupted action, captions vanishing before speech ends, no closing frame)?',
    'A first viewer made these claims (some may be wrong). For each, confirm only if the attached frames or timed words support it, else withdraw:',
    claims,
    'Reply ONLY JSON, Arabic Levantine text inside:',
    'score is 0-10. {"confirmed":[1],"withdrawn":[{"n":2,"why":"..."}],"new":[{"seconds":"28-31","severity":"blocking|error|warning","what":"...","evidence":"..."}],"endingComplete":true,"score":0,"fixes":["top fix 1","top fix 2","top fix 3"]}',
  ].join('\n'));
  const kept = (one.problems || []).filter((_, i) =>
    !(two.withdrawn || []).some(w => w.n === i + 1));
  const problems = [...kept, ...(two.new || [])];
  return { firstLook: one.firstLook, story: one.story, swipeAt: one.swipeAt, keepWatching: one.keepWatching,
    endingComplete: two.endingComplete, score: Math.min(...[one.score, two.score].map(x => x > 10 ? x / 10 : x)), problems,
    withdrawn: two.withdrawn || [], fixes: two.fixes || [], dir };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const film = argv.find(a => a.endsWith('.mp4'));
  if (!film) { console.error('node scripts/eyes-human.js <film.mp4> [--json]'); process.exit(2); }
  const r = look(path.resolve(film));
  if (argv.includes('--json')) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }
  console.log(`الدرجة: ${r.score}/10 — بسحب عند: ${r.swipeAt} — النهاية كاملة: ${r.endingComplete ? 'إي' : 'لأ'}`);
  console.log(`أول نظرة: ${r.firstLook}\nالقصة: ${r.story}`);
  for (const p of r.problems) console.log(`- [${p.severity}] ث ${p.seconds}: ${p.what}`);
  console.log(`بكمّل حضور؟ ${r.keepWatching}`);
  r.fixes.forEach((f, i) => console.log(`تصليح ${i + 1}: ${f}`));
}
module.exports = { look };
