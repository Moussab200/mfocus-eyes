#!/usr/bin/env node
// scripts/transcribe.js — يحوّل صوت فيديو لنص محلياً (ffmpeg + whisper.cpp، بدون إنترنت).
// الاستعمال: node scripts/transcribe.js <video> [--lang ar|en|auto] [--out <file.txt>] [--format text|srt]
// النموذج: models/whisper/ggml-small.bin (SHA256 متحقَّق، Defender نضيف). النص تقريبي: يخطئ بالكلمات المحكية العامية.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MODEL_DIR = process.env.WHISPER_MODEL_DIR || 'models/whisper';
const MODEL = 'ggml-small.bin';
let tmpSequence = 0;

function parseTimestamp(str) {
  const match = str.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})(?=\s|$)/);
  if (!match) return 0;
  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const s = parseInt(match[3], 10);
  const ms = parseInt(match[4].padEnd(3, '0'), 10);
  const seconds = h * 3600 + m * 60 + s + ms / 1000;
  if (m >= 60 || s >= 60 || !Number.isFinite(seconds)) return 0;
  return Number(seconds.toFixed(3));
}

function parseSrt(srtText) {
  if (!srtText || typeof srtText !== 'string') return [];
  const normalized = srtText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n\s*\n/);
  const segments = [];
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    const arrowIdx = lines.findIndex(l => l.includes('-->'));
    if (arrowIdx === -1) continue;
    const timeLine = lines[arrowIdx];
    const parts = timeLine.split('-->');
    if (parts.length < 2) continue;
    const start = parseTimestamp(parts[0]);
    const end = parseTimestamp(parts[1]);
    const text = lines.slice(arrowIdx + 1).join('\n').trim();
    segments.push({ start, end, text });
  }
  return segments;
}

function transcribe(video, lang = 'auto', out, format = 'text') {
  if (typeof lang === 'object' && lang !== null) {
    const opts = lang;
    lang = opts.lang || 'auto';
    out = opts.out;
    format = opts.format || 'text';
  } else if (typeof out === 'object' && out !== null) {
    const opts = out;
    out = opts.out;
    format = opts.format || 'text';
  } else {
    if (lang === 'srt' || lang === 'text') {
      format = lang;
      lang = 'auto';
    }
    if ((out === 'srt' || out === 'text') && arguments.length < 4) {
      format = out;
      out = undefined;
    }
  }

  if (!['ar', 'en', 'auto'].includes(lang)) throw new Error('Invalid language: expected ar, en, or auto');
  if (!['text', 'srt'].includes(format)) throw new Error('Invalid format: expected text or srt');
  if (!fs.existsSync(path.join(MODEL_DIR, MODEL))) throw new Error(`النموذج ناقص: ${MODEL_DIR}/${MODEL}`);
  const isSrt = format === 'srt';
  const defaultExt = isSrt ? '.transcript.srt' : '.transcript.txt';
  const dest = path.resolve(out || video.replace(/\.[^./\\]+$/, '') + defaultExt);
  // اسم مؤقت فريد لكل عملية، منشان تفريغين بنفس الوقت ما يكتبوا فوق بعض
  const tmpFile = '_tmp-' + process.pid + '-' + Date.now() + '-' + (++tmpSequence) + (isSrt ? '.srt' : '.txt');
  const formatOpt = isSrt ? 'srt' : 'text';

  // cwd = مجلد النموذج، والنص بيتكتب باسم نسبي (بدون نقطتين) وبعدين بنسخه للوجهة
  const tmp = path.join(MODEL_DIR, tmpFile);
  try {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-i', path.resolve(video), '-vn',
      '-af', `whisper=model=${MODEL}:language=${lang}:queue=10:destination=${tmpFile}:format=${formatOpt}`,
      '-f', 'null', '-'], { cwd: MODEL_DIR, encoding: 'utf8', windowsHide: true, timeout: 3600000, killSignal: 'SIGKILL' });
    if (r.error || r.status !== 0 || !fs.existsSync(tmp)) throw new Error('فشل التحويل: ' + (r.stderr || (r.error && r.error.message) || '').slice(0, 300));
    if (fs.statSync(tmp).size > 16 * 1024 * 1024) throw new Error('حجم التفريغ أكبر من الحد المسموح (16 ميغابايت)');
    const stagingDir = fs.mkdtempSync(path.join(path.dirname(dest), '.transcribe-'));
    const staged = path.join(stagingDir, 'transcript');
    try {
      fs.copyFileSync(tmp, staged, fs.constants.COPYFILE_EXCL);
      fs.linkSync(staged, dest);
    } catch (error) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch (cleanupError) {
        error.cause = cleanupError;
      }
      throw error;
    }
    fs.rmSync(stagingDir, { recursive: true, force: true });
  } catch (error) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // Preserve the conversion or copy error if cleanup also fails.
    }
    throw error;
  }
  fs.unlinkSync(tmp);
  const text = fs.readFileSync(dest, 'utf8');
  const segments = isSrt ? parseSrt(text) : [];
  return { dest, text, segments };
}

if (require.main === module) {
  const a = process.argv.slice(2);
  const opt = (k, d) => {
    const eq = a.find(x => x.startsWith(k + '='));
    const index = a.indexOf(k);
    if (!eq && index === -1) return d;
    const value = eq ? eq.slice(k.length + 1) : a[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${k}`);
    }
    return value;
  };
  if (!a[0] || a[0].startsWith('--')) {
    console.log('Usage: node scripts/transcribe.js <video> [--lang ar|en|auto] [--out file.txt] [--format text|srt]');
    process.exit(1);
  }
  const { dest, text } = transcribe(a[0], opt('--lang', 'auto'), opt('--out'), opt('--format', 'text'));
  console.log(`saved: ${dest}\n${text}`);
}

module.exports = { transcribe, parseSrt };

