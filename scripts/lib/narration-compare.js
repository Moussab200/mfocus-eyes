'use strict';

const MAX_COMPARISON_CELLS = 2000000;

function tokensOf(text) {
  const superscript = '⁰¹²³⁴⁵⁶⁷⁸⁹';
  const subscript = '₀₁₂₃₄₅₆₇₈₉';
  const normalized = text
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu, value =>
      '^' + Array.from(value, character => superscript.indexOf(character)).join(''))
    .replace(/[₀₁₂₃₄₅₆₇₈₉]+/gu, value =>
      '_' + Array.from(value, character => subscript.indexOf(character)).join(''))
    .normalize('NFKC').toLowerCase()
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/gu, character => {
      const code = character.charCodeAt(0);
      return String(code - (code <= 0x0669 ? 0x0660 : 0x06f0));
    })
    .replace(/\u066b/gu, '.').replace(/\u066c/gu, ',')
    .replace(/\u066a/gu, '%').replace(/\u2212/gu, '-')
    .replace(/[\u2044\u2215]/gu, '/')
    .replace(/≤/gu, '<=').replace(/≥/gu, '>=').replace(/≠/gu, '!=')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '');
  const tokens = normalized.match(
    /\d+(?:[.,]\d+)*|\.\d+|[\p{L}\p{M}]+|\p{N}+|<=|>=|!=|==|[\p{S}\[\]{}()<>=+*\/%^:&|°_!-]/gu
  ) || [];
  return tokens.map(token => {
    if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u.test(token)) return token.replace(/,/gu, '');
    return /^\.\d/u.test(token) ? '0' + token : token;
  });
}

function stream(units) {
  const tokens = [];
  const checked = units.map((unit, unitIndex) => {
    const first = tokens.length;
    tokensOf(unit.text).forEach((text, wordIndex) => tokens.push({ text, unitIndex, wordIndex }));
    return { ...unit, first, last: tokens.length - 1 };
  });
  return { units: checked, tokens };
}

function reference(source, index) {
  const token = source.tokens[index];
  const unit = source.units[token.unitIndex];
  return {
    text: token.text, tokenIndex: index, wordIndex: token.wordIndex,
    id: unit.id, start: unit.start ?? null, end: unit.end ?? null,
    locations: unit.locations,
  };
}

function compare(expected, actual) {
  const n = expected.tokens.length, m = actual.tokens.length;
  if ((n + 1) * (m + 1) > MAX_COMPARISON_CELLS) {
    throw Object.assign(new Error('النص طويل للفحص الحالي؛ يلزم تقسيمه ومراجعته'), {
      code: 'comparison-limit', locations: [],
    });
  }
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = expected.tokens[i].text === actual.tokens[j].text
        ? 1 + table[(i + 1) * width + j + 1]
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const pairs = [], missing = [], extra = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && expected.tokens[i].text === actual.tokens[j].text) {
      pairs.push([i++, j++]);
    } else if (j < m && (i === n || table[i * width + j + 1] >= table[(i + 1) * width + j])) {
      extra.push(j++);
    } else missing.push(i++);
  }
  const available = new Map();
  for (const index of extra) {
    const text = actual.tokens[index].text;
    if (!available.has(text)) available.set(text, []);
    available.get(text).push(index);
  }
  const movedExpected = new Set(), movedActual = new Set(), reordered = [];
  for (const index of missing) {
    const candidates = available.get(expected.tokens[index].text);
    if (candidates?.length) {
      const target = candidates.shift();
      movedExpected.add(index);
      movedActual.add(target);
      reordered.push({ from: reference(expected, index), to: reference(actual, target) });
    }
  }
  const numbers = source => source.tokens.flatMap((token, index) =>
    /^\d/u.test(token.text) ? [reference(source, index)] : []);
  const expectedNumbers = numbers(expected), actualNumbers = numbers(actual);
  return {
    ok: n > 0 && pairs.length === n && pairs.length === m,
    matchedTokens: pairs.length, expectedTokens: n, actualTokens: m, pairs,
    omitted: missing.filter(index => !movedExpected.has(index)).map(index => reference(expected, index)),
    added: extra.filter(index => !movedActual.has(index)).map(index => reference(actual, index)),
    reordered,
    numbers: JSON.stringify(expectedNumbers.map(item => item.text)) ===
      JSON.stringify(actualNumbers.map(item => item.text))
      ? null : { expected: expectedNumbers, actual: actualNumbers },
  };
}

function compareText(expectedText, actualText, {
  expectedPath = '<narration>', actualPath = '<transcript>',
} = {}) {
  if (typeof expectedText !== 'string' || typeof actualText !== 'string') {
    throw new TypeError('يلزم نص السرد ونص التفريغ');
  }
  const units = (text, file, prefix) => text.split(/\r\n|\n|\r/u).map((line, index) => ({
    id: `${prefix}:${index + 1}`, text: line,
    locations: [{ path: file, line: index + 1 }],
  }));
  return compare(
    stream(units(expectedText, expectedPath, 'narration')),
    stream(units(actualText, actualPath, 'asr'))
  );
}

module.exports = { tokensOf, stream, compare, compareText };

