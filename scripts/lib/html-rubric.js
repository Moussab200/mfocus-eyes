'use strict';

// Static authoring estimates only. Never executes HTML, CSS, or JavaScript.
const INHERITED = ['font-size', 'color', 'fill', 'visibility'];
const round = n => Math.round(n * 100) / 100;
const clamp = n => Math.max(0, Math.min(1, n));
const average = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const number = x =>
  typeof x === 'string' && x.trim() &&
  Number.isFinite(Number(x)) ? Number(x) : null;

function declarations(text) {
  const out = {};
  for (const part of text.split(';')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] =
      part.slice(i + 1).trim();
  }
  return out;
}

function attributes(text) {
  const out = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of text.matchAll(re)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

function matches(node, selector) {
  if (/^#[\w-]+$/.test(selector)) return node.a.id === selector.slice(1);
  if (/^\.[\w-]+$/.test(selector)) {
    return (node.a.class || '').split(/\s+/).includes(selector.slice(1));
  }
  const attr = selector.match(/^\[data-el=["']([\w-]+)["']\]$/);
  if (attr) return node.a['data-el'] === attr[1];
  return /^[a-z][\w-]*$/i.test(selector) &&
    node.tag === selector.toLowerCase();
}

function parse(html) {
  const warnings = [];
  let css = '';
  let script = '';
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  html = html.replace(
    /<(style|script)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi,
    (_, tag, body) => {
      if (tag.toLowerCase() === 'style') css += '\n' + body;
      else script += '\n' + body;
      return '';
    }
  );

  const rules = [];
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let cssSafe = true;
  // Reject at-rules here. Unmatched/nested braces remain in residue below.
  // A brace-pattern check here would also reject ordinary adjacent rules.
  if (/@/.test(css)) cssSafe = false;
  const residue = css.replace(/([^{}]+)\{([^{}]*)\}/g, (_, selectors, body) => {
    const list = selectors.trim().split(',').map(s => s.trim());
    if (!list.every(s => /^(?:#[\w-]+|\.[\w-]+|[a-z][\w-]*)$/i.test(s))) {
      cssSafe = false;
      return '';
    }
    for (const selector of list) {
      rules.push({
        selector,
        specificity: selector[0] === '#' ? 100 : selector[0] === '.' ? 10 : 1,
        values: declarations(body),
      });
    }
    return '';
  });
  if (residue.trim()) cssSafe = false;
  if (/!important|\bvar\(|\bcalc\(/i.test(css)) cssSafe = false;
  if (!cssSafe) warnings.push('Unsupported CSS: layout/text/contrast are unknown.');

  const document = { tag: 'document', a: {}, children: [], ownText: '' };
  const stack = [document];
  const nodes = [];
  const voids = new Set(
    'area base br col embed hr img input link meta param source track wbr'.split(' ')
  );
  const tokens = /<\/?[a-zA-Z][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>|[^<]+/g;

  for (const m of html.matchAll(tokens)) {
    const token = m[0];
    if (!token.startsWith('<')) {
      stack.at(-1).ownText += token;
      continue;
    }
    const close = token.match(/^<\/([\w:-]+)/);
    if (close) {
      const name = close[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === name) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const open = token.match(/^<([\w:-]+)([\s\S]*?)\/?>$/);
    if (!open) continue;
    const node = {
      tag: open[1].toLowerCase(),
      a: attributes(open[2]),
      parent: stack.at(-1),
      children: [],
      ownText: '',
      style: {},
    };
    node.parent.children.push(node);
    nodes.push(node);
    if (!voids.has(node.tag) && !/\/>$/.test(token)) stack.push(node);
  }

  for (const node of nodes) {
    const style = {};
    for (const key of INHERITED) {
      if (node.parent.style?.[key]) style[key] = node.parent.style[key];
    }
    // SVG presentation attributes have lower precedence than stylesheet rules.
    for (const key of ['font-size', 'fill', 'color']) {
      if (node.a[key]) style[key] = node.a[key];
    }
    rules.filter(r => matches(node, r.selector))
      .sort((a, b) => a.specificity - b.specificity)
      .forEach(r => Object.assign(style, r.values));
    Object.assign(style, declarations(node.a.style || ''));
    node.style = style;
  }
  return { nodes, script, cssSafe, warnings };
}

function rgb(value) {
  if (typeof value !== 'string') return null;
  value = value.trim().toLowerCase();
  const named = { black: '#000000', white: '#ffffff' };
  value = named[value] || value;
  let m = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (m) {
    const h = m[1].length === 3
      ? [...m[1]].map(c => c + c).join('') : m[1];
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
  }
  m = value.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
  if (!m) return null;
  const channels = m.slice(1).map(Number);
  return channels.every(c => c <= 255) ? channels : null;
}

function contrastRatio(foreground, background) {
  const a = rgb(foreground);
  const b = rgb(background);
  if (!a || !b) return null;
  const luminance = channels => channels.map(v => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function stripJsComments(source) {
  // Preserve quoted strings while removing comments.
  return source.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    token => token.startsWith('//') || token.startsWith('/*')
      ? ' '.repeat(token.length) : token
  );
}

function motionEvidence(source) {
  source = stripJsComments(source);
  // Mask strings to avoid finding fake calls inside string literals.
  const mask = source.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    s => ' '.repeat(s.length)
  );
  const events = [];
  let safe = !/\b(?:for|while|function|if)\b|=>|`/.test(mask + (
    source.includes('`') ? '`' : ''
  ));
  const call = /\b[\w$]+\.(to|from|fromTo|set|add|call|staggerTo)\s*\(/g;
  const literal = /^\s*(["'])([^"'\\]+)\1\s*,\s*\{([^{}]*)\}\s*,\s*(\d+(?:\.\d+)?)\s*\)/;

  for (const found of mask.matchAll(call)) {
    const rest = source.slice(found.index + found[0].length);
    const m = rest.match(literal);
    if (!m || !['to', 'from'].includes(found[1])) {
      safe = false;
      continue;
    }
    const props = {};
    for (const part of m[3].split(',')) {
      const p = part.match(/^\s*([A-Za-z]\w*)\s*:\s*(.*?)\s*$/);
      if (!p) { safe = false; continue; }
      props[p[1]] = p[2];
    }
    const duration = number(props.duration);
    if (duration === null || duration <= 0 ||
        ['repeat', 'delay', 'stagger', 'keyframes'].some(k => k in props)) {
      safe = false;
      continue;
    }
    const families = new Set();
    if (['x', 'y', 'xPercent', 'yPercent'].some(k => k in props)) {
      families.add('translation');
    }
    if (['scale', 'scaleX', 'scaleY'].some(k => k in props)) {
      families.add('scale');
    }
    if (['rotation', 'rotationX', 'rotationY'].some(k => k in props)) {
      families.add('rotation');
    }
    if (['opacity', 'autoAlpha'].some(k => k in props)) families.add('opacity');
    const accepted = new Set([
      'duration', 'ease', 'x', 'y', 'xPercent', 'yPercent',
      'scale', 'scaleX', 'scaleY', 'rotation', 'rotationX', 'rotationY',
      'opacity', 'autoAlpha',
    ]);
    if (Object.keys(props).some(k => !accepted.has(k))) safe = false;
    for (const [key, value] of Object.entries(props)) {
      if (key !== 'ease' && number(value) === null) safe = false;
    }
    events.push({
      selector: m[2], start: Number(m[4]), end: Number(m[4]) + duration,
      families: [...families],
    });
  }
  // Chained calls are outside the supported grammar.
  if (/\)\s*\.(?:to|from|fromTo|set|add)\s*\(/.test(mask)) safe = false;
  return { events, safe };
}

function judgeHtml(html, options = {}) {
  if (typeof html !== 'string') throw new TypeError('html must be a string');
  if (html.length > 2_000_000) throw new RangeError('HTML exceeds 2 MB limit');
  const parsed = parse(html);
  const { nodes, cssSafe, warnings } = parsed;
  const roots = nodes.filter(n => n.a.id === 'root');
  const root = roots.length === 1 ? roots[0] : null;
  const width = options.width ?? number(root?.a['data-width']);
  const height = options.height ?? number(root?.a['data-height']);
  const duration = options.duration ?? number(root?.a['data-duration']);
  const minContrast = options.minContrast ?? 4.5;

  for (const [key, value] of Object.entries({ width, height, duration, minContrast })) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new TypeError(`${key} must be positive and finite`);
    }
  }
  if (duration > 3600) throw new RangeError('duration exceeds 3600 seconds');
  if (!Array.isArray(options.words ?? [])) throw new TypeError('words must be an array');

  const metrics = {};
  function metric(name, values, evidence) {
    const known = values.filter(Number.isFinite);
    metrics[name] = {
      score: known.length ? round(10 * average(known.map(clamp))) : null,
      coverage: values.length ? round(known.length / values.length) : 0,
      evidence,
    };
  }
  if (!root) {
    warnings.push('Exactly one #root is required for layout estimates.');
  }
  const inside = node => {
    for (let n = node; n; n = n.parent) if (n === root) return true;
    return false;
  };
  const content = nodes.filter(n => n !== root && inside(n));
  const editable = content.filter(n => n.a['data-el']);
  const ids = editable.map(n => n.a['data-el']);
  if (new Set(ids).size !== ids.length) warnings.push('Duplicate data-el values.');

  const motion = motionEvidence(parsed.script);
  if (motion.events.some(e => !content.some(n => matches(n, e.selector)))) {
    motion.safe = false;
  }
  if (!motion.safe) warnings.push('Unsupported JavaScript/GSAP; motion is unknown.');

  const length = (value, base) => {
    if (value === '0') return 0;
    const m = String(value || '').match(/^(-?\d+(?:\.\d+)?)(px|%)$/);
    return m ? Number(m[1]) * (m[2] === '%' ? base / 100 : 1) : null;
  };
  const transformed = node => {
    for (let n = node; n && n !== root.parent; n = n.parent) {
      const s = n.style || {};
      if ((s.transform && s.transform !== 'none') ||
          s.animation || s.transition || s.zoom ||
          (s.opacity && s.opacity !== '1') || n.a.transform ||
          s.filter || s['clip-path'] || s['mix-blend-mode']) return true;
    }
    // Animated geometry cannot be inferred from static CSS boxes.
    return !motion.safe || motion.events.some(e =>
      e.families.some(f => f !== 'opacity') &&
      (() => {
        for (let n = node; n && inside(n); n = n.parent) {
          if (matches(n, e.selector)) return true;
        }
        return false;
      })()
    );
  };
  const boxes = new Map();
  if (root) boxes.set(root, { x: 0, y: 0, w: width, h: height });
  function box(node) {
    if (boxes.has(node)) return boxes.get(node);
    let result = null;
    const p = node.parent && box(node.parent);
    const s = node.style;
    if (cssSafe && p && s.position === 'absolute' &&
        !transformed(node) && !('padding' in s) && !('border' in s) &&
        !['right', 'bottom', 'min-width', 'max-width', 'min-height', 'max-height']
          .some(k => k in s)) {
      const x = length(s.left, p.w);
      const y = length(s.top, p.h);
      const w = length(s.width, p.w);
      const h = length(s.height, p.h);
      if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) {
        result = { x: p.x + x, y: p.y + y, w, h };
      }
    }
    boxes.set(node, result);
    return result;
  }
  function interval(node) {
    let start = 0;
    let end = duration;
    for (let n = node; n && inside(n); n = n.parent) {
      const hasStart = 'data-start' in n.a;
      const hasDuration = 'data-duration' in n.a;
      const clip = (n.a.class || '').split(/\s+/).includes('clip');
      if (hasStart || hasDuration || clip) {
        const a = number(n.a['data-start']);
        const d = number(n.a['data-duration']);
        if (a === null || d === null || a < 0 || d <= 0) return null;
        // Contract: all times are absolute composition seconds.
        start = Math.max(start, a);
        end = Math.min(end, a + d);
      }
    }
    return end > start ? { start, end } : null;
  }
  function hidden(node) {
    for (let n = node; n && inside(n); n = n.parent) {
      if (n.style.display === 'none' || n.style.visibility === 'hidden' ||
          n.style.opacity === '0' || 'hidden' in n.a) return true;
    }
    return false;
  }
  const windows = [];
  for (let start = 0; start < duration; start += 2.5) {
    windows.push({ start, end: Math.min(duration, start + 2.5) });
  }
  function active(node, win) {
    const t = interval(node);
    return !hidden(node) && t && t.start < win.end && t.end > win.start;
  }
  function role(node, name) {
    return node.a['data-rubric-role'] === name ||
      (node.a['data-el'] || '').split('-').includes(name);
  }
  const textNodes = content.filter(n =>
    n.ownText.replace(/&(?:#\d+|#x[\da-f]+|\w+);/gi, 'x').trim() &&
    !['head', 'title', 'defs', 'metadata'].includes(n.tag) && !hidden(n)
  );
  function descendantOf(node, ancestor) {
    for (let n = node; n; n = n.parent) if (n === ancestor) return true;
    return false;
  }

  const heroValues = windows.map(win => {
    if (!root || !cssSafe) return null;
    const heroes = editable.filter(n => role(n, 'hero') && active(n, win));
    if (heroes.length !== 1) return 0;
    const b = box(heroes[0]);
    if (!b) return null;
    const visibleWidth = Math.max(0,
      Math.min(width, b.x + b.w) - Math.max(0, b.x));
    const cx = (b.x + b.w / 2) / width;
    const cy = (b.y + b.h / 2) / height;
    const center = clamp(1 - Math.abs(cx - 0.5) / 0.25);
    const vertical = cy < 0.4 ? clamp(1 - (0.4 - cy) / 0.25)
      : cy > 0.55 ? clamp(1 - (cy - 0.55) / 0.25) : 1;
    return clamp(visibleWidth / (0.62 * width)) * center * vertical;
  });
  metric('heroSize', heroValues,
    'One identified hero/window; CSS box width >=62%, center x=50%, y=40–55%. SVG padding/clipping unverified.');

  const lowerValues = windows.map(win => {
    if (!root || !cssSafe) return null;
    const candidates = editable.filter(n => role(n, 'secondary') && active(n, win));
    let best = 0;
    let unknown = false;
    for (const node of candidates) {
      const b = box(node);
      if (!b) { unknown = true; continue; }
      const labeled = textNodes.some(t => descendantOf(t, node) && active(t, win));
      if (!labeled || b.y < 0.72 * height) continue;
      const w = Math.max(0, Math.min(width, b.x + b.w) - Math.max(0, b.x));
      const h = Math.max(0,
        Math.min(height, b.y + b.h) - Math.max(0.75 * height, b.y));
      best = Math.max(best, clamp(w * h / (width * height * 0.05)));
    }
    return best === 1 ? 1 : unknown ? null : best;
  });
  metric('lowerThirdFill', lowerValues,
    'Labeled secondary below 72%; full credit for one box covering 5% of frame inside bottom quarter. Burned captions unavailable.');

  metric('textSize', textNodes.map(node => {
    if (!cssSafe || transformed(node) || node.tag === 'text' ||
        node.tag === 'tspan') return null; // SVG viewBox scale needs rendering.
    const size = length(node.style['font-size'], 0);
    return size === null || !/px$/.test(node.style['font-size'] || '')
      ? null : clamp(size / (54 * width / 1080));
  }), `${textNodes.length} text runs; inherited px sizes only; SVG text scale unknown.`);

  metric('elementCount', windows.map(win => {
    if (!root || new Set(ids).size !== ids.length ||
        editable.some(n => !interval(n))) return null;
    const visible = editable.filter(n => active(n, win));
    const labels = textNodes.filter(n => active(n, win)).length;
    if (!visible.length) return 0;
    return Math.min(clamp(6 / visible.length), labels ? clamp(3 / labels) : 1);
  }), 'Per window: <=6 editable elements and <=3 text runs; nested edits count separately.');

  const rawWords = options.words ?? [];
  const words = rawWords.filter(w => w &&
    typeof w.text === 'string' && w.text.trim() &&
    Number.isFinite(w.start) && Number.isFinite(w.end) &&
    w.start >= 0 && w.end > w.start && w.end <= duration);
  if (words.length !== rawWords.length) warnings.push('Invalid/out-of-range word timings ignored.');
  const clipCues = content.filter(n =>
    (n.a.class || '').split(/\s+/).includes('clip')
  ).map(interval).filter(Boolean).map(t => t.start);
  const cues = [...new Set([
    ...clipCues,
    ...(motion.safe ? motion.events.map(e => e.start) : []),
  ].filter(t => t >= 0 && t < duration))].sort((a, b) => a - b);
  let timing = null;
  if (words.length && motion.safe) {
    if (!cues.length) timing = 0;
    else {
      const aligned = cues.filter(t =>
        words.some(w => Math.abs(w.start - t) <= 0.2)).length / cues.length;
      const points = [0, ...cues, duration];
      const gap = Math.max(...points.slice(1).map((t, i) => t - points[i]));
      const busiest = Math.max(...cues.map(t =>
        cues.filter(c => c >= t && c < t + 1).length));
      timing = aligned * clamp(1.5 / Math.max(1.5, gap)) *
        clamp(4 / Math.max(4, busiest));
    }
  }
  metric('timingDensity', [timing],
    `${cues.length} unique cues; ${words.length} valid words; ±0.2s alignment, <=1.5s gaps, <=4 cues/s.`);

  const families = new Set(motion.events.flatMap(e => e.families));
  const animatedWindows = windows.filter(win => motion.events.some(e =>
    e.families.length && e.start < win.end && e.end > win.start)).length;
  metric('motionVariety', [motion.safe
    ? clamp(families.size / 4) * animatedWindows / windows.length : null],
  `Literal property families: ${[...families].join(', ') || 'none'}; property presence does not prove visible motion.`);

  metric('contrast', textNodes.map(node => {
    if (!cssSafe || transformed(node) ||
        node.tag === 'text' || node.tag === 'tspan') return null;
    let background = null;
    for (let n = node; n && inside(n); n = n.parent) {
      if (n.style['background-image']) return null;
      const value = n.style['background-color'] || n.style.background;
      if (value && value !== 'transparent') {
        background = value;
        break;
      }
    }
    const ratio = contrastRatio(node.style.color, background);
    return ratio === null ? null : clamp(ratio / minContrast);
  }), `Solid CSS text/background ratio >=${minContrast}:1; overlap and compositing unverified.`);

  const entries = Object.values(metrics);
  const known = entries.filter(m => m.score !== null);
  // Coverage also discounts partially supported metrics.
  const coverage = average(entries.map(m => m.coverage));
  const overall = average(entries.map(m => (m.score ?? 0) * m.coverage));
  warnings.push('Static CSS boxes are proxies, not visible artwork measurements.');
  return {
    version: 1,
    overall: round(overall),
    knownAverage: known.length ? round(average(known.map(m => m.score))) : null,
    coverage: round(coverage),
    metrics,
    warnings,
  };
}

module.exports = { judgeHtml, contrastRatio };
