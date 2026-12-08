'use strict';

function timestamp(ms) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`;
}

// Assumes ordered { word, start, end } records with times in seconds.
function wordsToSrt(words, maxChars = 32, maxWords = 6) {
  const blocks = [];
  let parts = [], length = 0, start, end;
  function flush() {
    if (!parts.length) return;
    blocks.push(`${blocks.length + 1}\n${timestamp(start)} --> ${timestamp(end)}\n${parts.join(' ')}`);
    parts = [];
    length = 0;
  }
  for (const { word, start: from, end: to } of words) {
    const token = String(word ?? '').trim().replace(/\s+/gu, ' ');
    if (!token) continue;
    const first = Math.round(from * 1000), last = Math.round(to * 1000);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || from < 0 || to < from) {
      throw new RangeError('Invalid word timing');
    }
    // A token longer than maxChars gets its own cue.
    if (parts.length && (parts.length >= maxWords || length + 1 + token.length > maxChars)) flush();
    if (!parts.length) start = first;
    length += token.length + Number(parts.length > 0);
    parts.push(token);
    end = Math.max(parts.length === 1 ? start : end, last);
  }
  flush();
  return blocks.length ? `${blocks.join('\n\n')}\n` : '';
}

// Cue start and end are returned in seconds.
function parseSrt(text) {
  const input = text.replace(/\r\n?/g, '\n').trim();
  if (!input) return [];
  const time = String.raw`(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})`;
  const timing = new RegExp(`^${time}\\s+-->\\s+${time}$`);
  const seconds = (h, m, s, ms) => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
  return input.split(/\n(?:[ \t]*\n)+/).map((block) => {
    const [id, range, ...lines] = block.split('\n');
    const match = timing.exec(range?.trim());
    if (!/^\d+$/.test(id.trim()) || !match || !lines.length) throw new SyntaxError('Invalid SRT cue');
    return { index: Number(id), start: seconds(...match.slice(1, 5)),
      end: seconds(...match.slice(5, 9)), text: lines.join('\n') };
  });
}

module.exports = { wordsToSrt, parseSrt };
