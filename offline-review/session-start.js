'use strict';

// 仅按开场毫秒统计同时开场的场数。这个索引只供显示，选场和校正仍按各自的场次号。
function buildSessionStarts(sessions, full) {
  if (!Array.isArray(sessions) || typeof full !== 'function') return null;
  const starts = new Map();
  for (const session of sessions) {
    const ms = session?.startMs;
    if (!Number.isSafeInteger(ms) || ms < 0 || ms >= Date.UTC(2100, 0, 1)) return null;
    const known = starts.get(ms);
    if (known) {
      known.ties++;
      continue;
    }
    // 与概览共用 UTC+08:00 格式，整秒也保留秒位，非整秒保留三位毫秒。
    const text = full(ms);
    starts.set(ms, { text, dateTime: text.replace(' ', 'T') + '+08:00', ties: 1 });
  }
  return starts;
}

if (typeof module !== 'undefined') module.exports = buildSessionStarts;
