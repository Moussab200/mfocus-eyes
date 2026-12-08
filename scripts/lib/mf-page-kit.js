(function(root) {
'use strict';
// Plain browser JS. No clock, DOM, I/O, dependencies or mutable animation state.
const PAPER = '#f8f0dc', INK = '#39251e';
function stylePalette() {
  const palette = root.MF_STYLE;
  if (palette === undefined || palette === null) return null;
  if (!['bg', 'ground', 'primary', 'secondary', 'accent', 'label'].every(role => /^#[0-9a-f]{6}$/i.test(palette[role] || ''))) {
    throw new Error('Invalid window.MF_STYLE palette');
  }
  return palette;
}
function luminance(hex) {
  const channels = [1, 3, 5].map(offset => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function styleInk(palette) {
  const bg = luminance(palette.bg);
  const contrast = color => (Math.max(bg, luminance(color)) + 0.05) / (Math.min(bg, luminance(color)) + 0.05);
  return contrast(palette.label) >= contrast(palette.primary) ? palette.label : palette.primary;
}
const clamp = value => Math.max(0, Math.min(1, value));
const ease = Object.freeze({ clamp, linear: clamp, smooth: value => { const t = clamp(value); return t * t * (3 - 2 * t); } });

function validateCaptions(captions) {
  if (!Array.isArray(captions)) throw new Error('Invalid captions: expected an array');
  let previousEnd = 0;
  const checked = captions.map(cue => {
    if (!cue || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < previousEnd || cue.end <= cue.start ||
        !Array.isArray(cue.words) || !cue.words.length) throw new Error('Invalid caption interval/words');
    let wordEnd = cue.start;
    const words = cue.words.map(word => {
      if (!word || typeof word.text !== 'string' || !word.text.trim() || /[\r\n\0]/.test(word.text) ||
          !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < wordEnd || word.end <= word.start || word.end > cue.end) {
        throw new Error('Invalid caption word timing/text');
      }
      wordEnd = word.end;
      return Object.freeze({ text: word.text, start: word.start, end: word.end });
    });
    previousEnd = cue.end;
    return Object.freeze({ start: cue.start, end: cue.end, words: Object.freeze(words) });
  });
  return Object.freeze(checked);
}

// Rectangular clipped hatching; draw inside a saved element context.
function hatch(ctx, x, y, width, height, { gap = 12, color = stylePalette()?.ground || ctx.strokeStyle } = {}) {
  if (![x, y, width, height, gap].every(Number.isFinite) || width <= 0 || height <= 0 || gap < 2) throw new Error('Invalid hatch rectangle/gap');
  ctx.save();
  try {
    ctx.beginPath(); ctx.rect(x, y, width, height); ctx.clip();
    ctx.strokeStyle = color; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = -height; i < width; i += gap) { ctx.moveTo(x + i, y + height); ctx.lineTo(x + i + height, y); }
    ctx.stroke();
  } finally { ctx.restore(); }
}

function parchment(ctx) {
  const palette = stylePalette();
  ctx.save();
  try {
    ctx.fillStyle = palette?.bg || PAPER; ctx.fillRect(0, 0, 1080, 1920);
    ctx.strokeStyle = palette?.ground || '#dfd1b7'; ctx.lineWidth = 0.6;
    ctx.beginPath();
    for (let row = 0; row < 80; row++) {
      const y = row * 24 + 9, x = (row * 137) % 1080;
      ctx.moveTo(x, y); ctx.lineTo(Math.min(1080, x + 83), y + 2);
    }
    ctx.stroke();
    ctx.strokeStyle = palette?.secondary || '#cbb993'; ctx.lineWidth = 2; ctx.strokeRect(28, 28, 1024, 1864);
  } finally { ctx.restore(); }
}

function create(ctx, mf) {
  if (!ctx || !mf?.elements || !mf.state) throw new Error('Canvas context and window.MF are required');
  const elements = new Map();
  function register(name, defaults, draw) {
    if (!Object.hasOwn(mf.elements, name)) throw new Error(`Unknown Canvas element: ${name}`);
    if (elements.has(name)) throw new Error(`Element already registered: ${name}`);
    const d = { x: 0, y: 0, scale: 1, color: INK, ...defaults };
    if (typeof draw !== 'function' || ![d.x, d.y, d.scale].every(Number.isFinite) || d.scale <= 0 || typeof d.color !== 'string') {
      throw new Error(`Invalid draw/defaults for ${name}`);
    }
    elements.set(name, { defaults: Object.freeze(d), draw });
  }
  function draw(name, t) {
    const element = elements.get(name);
    if (!element) throw new Error(`Element is not registered: ${name}`);
    if (!Number.isFinite(t) || t < 0) throw new Error('Invalid element time');
    const d = element.defaults, edit = mf.state[name];
    const palette = stylePalette();
    const color = palette && d.color === INK ? styleInk(palette) : d.color;
    const frame = Object.freeze({ t: Math.max(0, t - edit.time), color: edit.color ?? color, paper: palette?.bg || PAPER });
    // Edit displacement is in frame pixels; scaling is around the default pivot.
    ctx.save();
    try {
      ctx.translate(d.x + edit.x, (name === 'caption' ? edit.baseline ?? d.y : d.y) + edit.y);
      ctx.scale(d.scale * edit.scale, d.scale * edit.scale);
      ctx.fillStyle = frame.color; ctx.strokeStyle = frame.color;
      element.draw(ctx, frame);
    } finally { ctx.restore(); }
  }
  function drawAll(t) {
    for (const name of Object.keys(mf.elements)) draw(name, t);
  }
  return Object.freeze({ register, draw, drawAll });
}

function drawCaption(ctx, frame, captions) {
  const cue = captions.find(item => frame.t >= item.start && frame.t < item.end);
  if (!cue) return;
  const fontSize = 56, maxWidth = 840, lineHeight = 78;
  ctx.save();
  try {
    ctx.font = `bold ${fontSize}px Georgia`; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    const number = /^[+\-−]?(?:[0-9٠-٩۰-۹]+(?:[,٬][0-9٠-٩۰-۹]{3})*(?:[.٫][0-9٠-٩۰-۹]+)?|[.٫][0-9٠-٩۰-۹]+)$/u;
    const units = new Set(('mm cm m km mg g kg t tonne tonnes ton tons lb lbs oz ml l mph kph km/h m/s s ms min h hz w kw mw kwh % ٪ percent °c °f ' +
      'مم سم م كم مل لتر غ كغ كجم غرام كيلوغرام طن كم/س م/ث ثانية ثواني دقيقة دقائق ساعة ساعات').split(' '));
    const groups = [];
    for (let index = 0; index < cue.words.length; index++) {
      const word = cue.words[index], next = cue.words[index + 1];
      if (next && number.test(word.text) && units.has(next.text.replace(/[.,;:?!،؛؟]+$/u, '').toLowerCase())) {
        groups.push([word, next]); index++;
      } else {
        groups.push([word]);
      }
    }
    if (cue.words.some(word => /(?=\p{Script_Extensions=Arabic})\p{Letter}/u.test(word.text))) {
      ctx.direction = 'rtl'; ctx.textAlign = 'center';
      const lines = []; let line = '';
      for (const group of groups) {
        const text = group.map(word => word.text).join(' ');
        if (ctx.measureText(text).width > maxWidth) throw new Error('Caption word exceeds safe width; shorten it');
        const candidate = line ? `${line} ${text}` : text;
        if (line && ctx.measureText(candidate).width > maxWidth) {
          lines.push(line); line = text;
        } else {
          line = candidate;
        }
      }
      if (line) lines.push(line);
      if (lines.length > 2) throw new Error('Caption exceeds two safe lines; split the cue');
      ctx.fillStyle = frame.color;
      // Preserve logical order; Canvas shapes and reorders each complete line.
      lines.forEach((text, index) => ctx.fillText(text, 0, (index - lines.length + 1) * lineHeight));
      return;
    }
    const space = ctx.measureText(' ').width;
    const lines = []; let line = [], width = 0;
    for (const group of groups) {
      const items = group.map(word => ({ word, width: ctx.measureText(word.text).width }));
      const groupWidth = items.reduce((total, item) => total + item.width, 0) + space * (items.length - 1);
      if (groupWidth > maxWidth) throw new Error('Caption word exceeds safe width; shorten it');
      if (line.length && width + space + groupWidth > maxWidth) { lines.push({ words: line, width }); line = []; width = 0; }
      for (const item of items) {
        if (line.length) width += space;
        line.push({ word: item.word, x: width, width: item.width }); width += item.width;
      }
    }
    if (line.length) lines.push({ words: line, width });
    if (lines.length > 2) throw new Error('Caption exceeds two safe lines; split the cue');
    lines.forEach((row, index) => {
      const y = (index - lines.length + 1) * lineHeight;
      for (const item of row.words) {
        const active = frame.t >= item.word.start && frame.t < item.word.end;
        const x = -row.width / 2 + item.x;
        if (active) { ctx.fillStyle = frame.color; ctx.fillRect(x - 5, y - fontSize, item.width + 10, fontSize + 12); }
        ctx.fillStyle = active ? frame.paper : frame.color;
        ctx.fillText(item.word.text, x, y);
      }
    });
  } finally { ctx.restore(); }
}

const api = Object.freeze({ create, ease, hatch, parchment, validateCaptions, drawCaption });
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.MFPageKit = api;
})(globalThis);
