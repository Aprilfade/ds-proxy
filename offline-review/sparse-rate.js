'use strict';

// 只处理按两位小数会变成零的正均值。用校正后次数和原始毫秒直接舍入。
function formatSparseRate(count, durationMs) {
  // 每 200 分钟一次恰好为 0.005，仍按常规两位小数进位。
  if (!Number.isSafeInteger(count) || count <= 0 || !Number.isSafeInteger(durationMs) || durationMs <= 0
    || count * 200 * 60000 >= durationMs) return null;
  const scaled = count * 60000 * 100000;
  if (!Number.isSafeInteger(scaled + durationMs)) return null;
  const units = Math.floor((scaled + durationMs / 2) / durationMs);
  // 五位小数的进位也不能把结果放到 0.005 的另一侧。
  if (units === 500) return '略低于 0.005';
  if (!units) return '不足 0.000005';
  return '0.' + String(units).padStart(5, '0');
}

if (typeof module !== 'undefined') module.exports = formatSparseRate;
