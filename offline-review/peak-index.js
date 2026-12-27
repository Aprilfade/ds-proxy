'use strict';

// 只读整场校正后的分段汇总。空索引表示确实无峰值，null 表示峰值计数不可信。
function buildPeakIndex(session) {
  const { startMs, endMs, stats, minutes, peak } = session || {};
  const minute = 60000;
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)
    || startMs < 0 || endMs <= startMs || endMs > Date.UTC(2100, 0, 1)
    || stats?.durationMs !== endMs - startMs || !Array.isArray(minutes)
    || minutes.length !== Math.ceil((endMs - startMs) / minute)) return null;

  const height = peak === null ? 0 : peak?.count;
  if (peak !== null && (!Number.isSafeInteger(height) || height <= 0)) return null;
  const indices = [];
  const ranks = new Map();
  let aligned = true;
  let raw = 0;
  let count = 0;
  for (let index = 0; index < minutes.length; index++) {
    const b = minutes[index];
    const start = startMs + index * minute;
    if (!Number.isSafeInteger(b?.count) || b.count < 0 || b.count > height
      || !Number.isSafeInteger(b.raw) || b.raw < b.count) return null;
    // 时间错位时只保留能与汇总核对的次数，页面停用按时间循环的入口。
    if (b.startMs !== start || b.endMs !== Math.min(endMs, start + minute)) aligned = false;
    raw += b.raw;
    count += b.count;
    if (height && b.count === height) {
      indices.push(index);
      // 按序定位和按段标注共用同一份顺序，翻页时不再扫描全场。
      ranks.set(index, indices.length);
    }
  }
  if (!Number.isSafeInteger(raw) || raw !== stats.raw || count !== stats.count) return null;
  if (peak && (!indices.length || peak.index !== indices[0] || peak.ties !== indices.length)) return null;
  return { indices, ranks, aligned };
}

if (typeof module !== 'undefined') module.exports = buildPeakIndex;
