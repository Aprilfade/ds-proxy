'use strict';

// 固定为能完整观察最长一档的场次。只读整场校正后的分钟表和开场汇总。
// 逐档核对累计数，避免混用文件时把缺失的档位当成零或把短场补齐。
function buildFixedOpenings(sessions, lengths) {
  const minute = 60000;
  if (!Array.isArray(lengths) || !lengths.length || lengths.some((n, i) =>
    !Number.isSafeInteger(n) || n <= 0 || (i && n <= lengths[i - 1]))) return null;

  const minutes = lengths[lengths.length - 1];
  const totals = {};
  for (const n of lengths) totals[n] = { raw: 0, count: 0, durationMs: 0 };
  let size = 0;
  let max = 0;
  for (const s of sessions) {
    const duration = s.endMs - s.startMs;
    if (s.stats.durationMs !== duration) return null;
    const included = duration >= minutes * minute;
    if (included) size++;
    let raw = 0;
    let count = 0;
    let index = 0;
    for (const n of lengths) {
      const opening = s.openings?.[n];
      if (duration < n * minute) {
        if (opening !== null) return null;
        continue;
      }
      while (index < n) {
        const b = s.minutes[index];
        const start = s.startMs + index * minute;
        if (b?.startMs !== start || b.endMs !== start + minute || !Number.isSafeInteger(b.count)
          || !Number.isSafeInteger(b.raw) || b.count < 0 || b.raw < b.count) return null;
        raw += b.raw;
        count += b.count;
        if (included) max = Math.max(max, b.count);
        index++;
      }
      if (opening?.durationMs !== n * minute || opening.raw !== raw || opening.count !== count) return null;
      if (included) {
        totals[n].raw += raw;
        totals[n].count += count;
        totals[n].durationMs += n * minute;
      }
    }
  }
  return { minutes, size, max, totals };
}

if (typeof module !== 'undefined') module.exports = buildFixedOpenings;
