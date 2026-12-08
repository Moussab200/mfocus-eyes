'use strict';

function validateWords(words) {
  if (!Array.isArray(words) || words.length === 0) {
    return { ok: false, problems: ['Expected a non-empty array of words.'] };
  }

  const problems = [];
  const intervals = [];
  let previousStart = -Infinity;

  for (let index = 0; index < words.length; index++) {
    const { word, start, end } = words[index] ?? {};
    if (typeof word !== 'string' || word.trim() === '') {
      problems.push(`Word ${index}: expected non-empty text.`);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      problems.push(`Word ${index}: start and end must be finite numbers.`);
      continue;
    }
    if (start < previousStart) {
      problems.push(`Word ${index}: start is earlier than the previous start.`);
    }
    previousStart = start;

    if (end <= start) {
      problems.push(`Word ${index}: end must be greater than start.`);
      continue;
    }
    intervals.push({ start, end, index });
  }

  // Check the timeline in chronological order without changing the input.
  intervals.sort((a, b) => a.start - b.start);
  if (intervals.length > 0) {
    let latestEnd = intervals[0].end;
    for (const { start, end, index } of intervals.slice(1)) {
      if (start < latestEnd) {
        problems.push(`Word ${index}: overlap with an earlier word.`);
      } else if (start - latestEnd > 1.5) {
        problems.push(`Word ${index}: gap exceeds 1.5 seconds.`);
      }
      latestEnd = Math.max(latestEnd, end);
    }

    // Total duration is the span from the earliest start to the latest end,
    // including internal pauses. It is used for the rate check.
    if (intervals.length === words.length) {
      const duration = latestEnd - intervals[0].start;
      if (!Number.isFinite(duration) || duration <= 0) {
        problems.push('Total duration must be finite and positive.');
      } else {
        const rate = words.length / duration;
        if (rate < 1.5 || rate > 5) {
          problems.push('Words per second must be between 1.5 and 5 inclusive.');
        }
      }
    }
  }

  return { ok: problems.length === 0, problems };
}

module.exports = { validateWords };
