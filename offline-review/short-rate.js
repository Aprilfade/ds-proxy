'use strict';

// 只核对各场的计入数和观察分母。短场按整场时长判定，不能把长场尾段单独算作一场。
function describeShortRates(sessions, totals) {
  const notes = new Map();
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const sums = { durationMs: 0, count: 0, raw: 0, duplicates: 0, conflicts: 0, conflictGroups: 0, invalid: 0, outside: 0 };
  const fields = Object.keys(sums);
  let shortCount = 0;
  let shortMs = 0;
  let complete = true;
  for (const s of sessions) {
    const { startMs, endMs, stats: t } = s;
    const kinds = t?.kinds;
    if (!valid(startMs) || !valid(endMs) || endMs <= startMs || endMs > Date.UTC(2100, 0, 1)
      || t?.durationMs !== endMs - startMs || !fields.every(key => valid(t[key]))
      || ![kinds?.chat, kinds?.gift, kinds?.sc, t.rows].every(valid)
      || kinds.chat + kinds.gift + kinds.sc !== t.count
      || t.rows !== t.invalid + t.outside + t.raw
      || (t.duplicates && !t.count) || (t.conflicts && !t.conflictGroups)
      || t.conflictGroups * 2 > t.conflicts
      || t.count + t.duplicates + t.conflicts !== t.raw) {
      complete = false;
      continue;
    }
    for (const key of fields) sums[key] += t[key];
    if (t.durationMs >= 60000) continue;
    shortCount += t.count;
    shortMs += t.durationMs;
    notes.set(s, '本场观察 ' + t.durationMs / 1000 + ' 秒，计入 ' + t.count + ' 次。每分钟均值按实长折算。');
  }

  // 一场缺项就停用整个短场小计，其他已核对的单场仍能独立显示。
  if (!complete || !valid(totals?.unassigned) || !valid(totals.rows)
    || totals.rows !== sums.raw + sums.invalid + sums.outside + totals.unassigned
    || !fields.every(key => valid(sums[key]) && totals[key] === sums[key])) return { notes, overview: null };
  if (!notes.size) return { notes, overview: '' };
  if (sessions.length === 1) return { notes, overview: '本场不足 60 秒，每分钟均值按实长折算。' };
  const scope = notes.size === sessions.length ? notes.size + ' 场均' : '其中 ' + notes.size + ' 场';
  const overview = scope + '不足 60 秒，共观察 ' + shortMs / 1000 + ' 秒，计入 ' + shortCount
    + ' 次。合计均值按各场实长折算，连续峰值不跨场拼接。';
  return { notes, overview };
}

if (typeof module !== 'undefined') module.exports = describeShortRates;
