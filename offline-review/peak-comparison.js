'use strict';

// 只看固定分段。校正前按有效行数取峰，校正后按计入次数取峰。
// 核对整场合计，确保取出的原峰可同时用于趋势纵轴、说明和校正区。
function compareFixedPeaks(session) {
  const { minutes, stats, startMs, endMs, rawPeak, peak } = session || {};
  const minute = 60000;
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)
    || startMs < 0 || endMs <= startMs || endMs > Date.UTC(2100, 0, 1)
    || stats?.durationMs !== endMs - startMs || !Array.isArray(minutes)
    || minutes.length !== Math.ceil((endMs - startMs) / minute)) return null;

  let before = null;
  let firstCount = 0;
  let shared = 0;
  let raw = 0;
  let count = 0;
  let ties = 0;
  const height = peak === null ? 0 : peak?.count;
  if (peak !== null && (!Number.isSafeInteger(height) || height < 1)) return null;
  for (let i = 0; i < minutes.length; i++) {
    const b = minutes[i];
    const start = startMs + i * minute;
    if (b?.startMs !== start || b.endMs !== Math.min(endMs, start + minute)
      || !Number.isSafeInteger(b.count) || b.count < 0 || b.count > height
      || !Number.isSafeInteger(b.raw) || b.raw < b.count) return null;
    raw += b.raw;
    count += b.count;
    const isPeak = height > 0 && b.count === height;
    if (isPeak) {
      if (!ties && i !== peak.index) return null;
      ties++;
    }
    if (!b.raw) continue;
    if (!before || b.raw > before.count) {
      before = { index: i, count: b.raw, ties: 0 };
      firstCount = b.count;
      // 后面遇到更高的原峰时，此前的并列和交集都不再作数。
      shared = 0;
    }
    if (b.raw === before.count) {
      before.ties++;
      if (isPeak) shared++;
    }
  }
  if (!Number.isSafeInteger(raw) || raw !== stats.raw || count !== stats.count
    || (peak && (!ties || ties !== peak.ties))) return null;
  const rebuilt = before ? rawPeak?.index !== before.index || rawPeak.count !== before.count
    || rawPeak.ties !== before.ties : rawPeak !== null;
  return { rawPeak: before, firstCount, shared, rebuilt };
}

if (typeof module !== 'undefined') module.exports = compareFixedPeaks;
