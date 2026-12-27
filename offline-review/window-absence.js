'use strict';

// 只解释满一分钟的场次。任一计入事件都能落入某个完整窗口。
function explainWindowAbsence(session) {
  const { startMs, endMs, stats, windowPeak, windowAudit } = session || {};
  const minute = 60000;
  if (windowPeak !== null || windowAudit != null
    || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)
    || startMs < 0 || endMs <= startMs || endMs > Date.UTC(2100, 0, 1)
    || stats?.durationMs !== endMs - startMs || stats.durationMs < minute) return null;

  // 完整场零计入时，重放不能单独解释零值。每个冲突组至少有两行。
  const { rows, invalid, outside, raw, conflicts, conflictGroups, kinds } = stats;
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  if (session.peak !== null || stats.count !== 0 || stats.duplicates !== 0
    || kinds?.chat !== 0 || kinds.gift !== 0 || kinds.sc !== 0
    || ![rows, invalid, outside, raw, conflictGroups].every(valid)
    || rows !== invalid + outside + raw || raw !== conflicts
    || (conflicts > 0 && !conflictGroups) || conflictGroups * 2 > conflicts) return null;

  // 此时没有可供窗内核对的分段。按整场逐段核对，避免只看首页就报空场。
  const minutes = session.minutes;
  if (!Array.isArray(minutes) || minutes.length !== Math.ceil(stats.durationMs / minute)) return null;
  let total = 0;
  for (let i = 0; i < minutes.length; i++) {
    const b = minutes[i];
    const start = startMs + i * minute;
    if (b?.startMs !== start || b.endMs !== Math.min(start + minute, endMs)
      || b.count !== 0 || b.duplicates !== 0 || !valid(b.raw) || b.raw !== b.conflicts) return null;
    total += b.raw;
  }
  if (total !== raw) return null;

  const label = '无峰值';
  if (!rows) return { label, reason: '本场没有输入行，计入 0 次' };
  const excluded = [];
  if (invalid) excluded.push('格式无效 ' + invalid + ' 行');
  if (outside) excluded.push('场外 ' + outside + ' 行');
  const prefix = excluded.length ? '本场输入 ' + rows + ' 行，' + excluded.join('、') + '。' : '';
  if (!raw) return { label, reason: prefix + '没有场内有效记录，计入 0 次' };
  const reason = prefix + (prefix ? '剩余 ' : '本场 ') + raw + ' 行有效记录因 '
    + conflictGroups + ' 组编号冲突全部排除，计入 0 次';
  return { label, reason, allConflicts: true };
}

if (typeof module !== 'undefined') module.exports = explainWindowAbsence;
