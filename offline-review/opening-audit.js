'use strict';

// 只读场次汇总。先核对整场，再把各档排除行数和截断影响交给对比表复用。
function buildOpeningAudit(session, lengths) {
  const minute = 60000;
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const fields = ['raw', 'count', 'duplicates', 'conflicts'];
  const { startMs, endMs, stats, minutes, openings, openingExcess } = session || {};
  if (!valid(startMs) || !valid(endMs) || endMs <= startMs || stats?.durationMs !== endMs - startMs
    || !Array.isArray(minutes) || minutes.length !== Math.ceil(stats.durationMs / minute)
    || !Array.isArray(lengths) || !lengths.length || !openings || !openingExcess) return null;

  const sum = { raw: 0, count: 0, duplicates: 0, conflicts: 0 };
  const result = {};
  let i = 0;
  function through(end) {
    for (; i < end; i++) {
      const b = minutes[i];
      const start = startMs + i * minute;
      if (b?.startMs !== start || b.endMs !== Math.min(start + minute, endMs)
        || !fields.every(k => valid(b[k])) || b.raw !== b.count + b.duplicates + b.conflicts
        || (b.duplicates && !b.count)) return false;
      for (const k of fields) sum[k] += b[k];
    }
    return true;
  }

  const groups = stats.conflictGroups;
  if (!valid(groups) || !valid(stats.conflicts) || groups * 2 > stats.conflicts || (!groups && stats.conflicts)) return null;
  let last = 0;
  let previousConflicts = 0;
  let previousExcess = 0;
  for (const n of lengths) {
    if (!valid(n) || n <= last) return null;
    last = n;
    const opening = openings[n];
    const excess = openingExcess[n];
    if (stats.durationMs < n * minute) {
      if (opening !== null || excess !== null) return null;
      result[n] = null;
      continue;
    }
    if (!through(n) || opening?.durationMs !== n * minute
      || opening.raw !== sum.raw || opening.count !== sum.count) return null;
    // 每个多计的编号在档内和档后都至少有一行。仅一行冲突时，矛盾必在档后才出现。
    // 相邻两档间每增加一行冲突，最多使一个编号进入或退出多计范围。
    const { duplicates, conflicts } = sum;
    if (!valid(excess) || excess > Math.min(groups, conflicts, stats.conflicts - conflicts)
      || (conflicts === 1 && !excess) || Math.abs(excess - previousExcess) > conflicts - previousConflicts) return null;
    // 若所有组都只有两行，扣除每个跨界组的一行后，档内只剩完整的两行组。
    if (groups * 2 === stats.conflicts && (conflicts - excess) % 2) return null;
    result[n] = { duplicates, conflicts, excess };
    previousConflicts = conflicts;
    previousExcess = excess;
  }
  if (!through(minutes.length) || !fields.every(k => valid(sum[k]) && sum[k] === stats[k])) return null;
  return result;
}

if (typeof module !== 'undefined') module.exports = buildOpeningAudit;
