'use strict';

// 全场正值连续峰的必要条件。正常选场复用已核过的固定峰，避免再次遍历分钟表。
// 缺少固定峰对照时，只从时间与校正后总次数均吻合的分段提取下限。
function windowPeakIssue(session, verifiedFixed) {
  const { startMs, endMs, minutes, windowPeak: peak } = session || {};
  const minute = 60000;
  const invalid = '连续窗口或分段贡献无效，请核对离线文件版本';
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)
    || startMs < 0 || endMs > Date.UTC(2100, 0, 1) || !Array.isArray(minutes)
    || !Number.isSafeInteger(peak?.count) || peak.count < 1
    || !Number.isSafeInteger(peak.startMs) || peak.endMs !== peak.startMs + minute
    || peak.startMs < startMs || peak.endMs > endMs || !Array.isArray(peak.parts)
    || !peak.parts.length || peak.parts.length > 2) return invalid;

  const last = Math.floor((peak.endMs - 1 - startMs) / minute);
  let previous = Math.floor((peak.startMs - startMs) / minute) - 1;
  let lastCount;
  let total = 0;
  for (const part of peak.parts) {
    if (!Number.isSafeInteger(part?.index) || part.index <= previous || part.index > last
      || !Number.isSafeInteger(part.count) || part.count < 1) return invalid;
    lastCount = minutes[part.index]?.count;
    if (!Number.isSafeInteger(lastCount) || part.count > lastCount) return invalid;
    previous = part.index;
    total += part.count;
  }
  if (!Number.isSafeInteger(total) || total !== peak.count) return invalid;

  function fromMinutes() {
    if (minutes.length !== Math.ceil((endMs - startMs) / minute)) return null;
    let sum = 0;
    let best = null;
    for (let i = 0; i < minutes.length; i++) {
      const b = minutes[i];
      const start = startMs + i * minute;
      if (b?.startMs !== start || b.endMs !== Math.min(start + minute, endMs)
        || !Number.isSafeInteger(b.count) || b.count < 0) return null;
      sum += b.count;
      if (b.count && (!best || b.count > best.count)) best = { index: i, count: b.count };
    }
    return Number.isSafeInteger(sum) && sum === session.stats?.count ? best : null;
  }

  // 每个完整段自身就是一个候选窗。短尾也一定能被场内最后一个完整窗覆盖。
  const fixed = verifiedFixed || fromMinutes();
  if (fixed) {
    const segment = '第 ' + (fixed.index + 1) + ' 段';
    if (peak.count < fixed.count) {
      return '按' + segment + '的计入次数，连续峰值至少为 ' + fixed.count + ' 次';
    }
    const cover = Math.min(startMs + fixed.index * minute, endMs - minute);
    if (peak.count === fixed.count && peak.startMs > cover) {
      return '覆盖' + segment + '的更早窗口已达到相同次数，请核对并列峰的起点';
    }
  }

  // 末毫秒所在段没有贡献时，向前移 1 毫秒也不会减计，不可能是最早峰。
  if (previous !== last) return '窗口末段没有计入次数，请核对最早峰的起点';
  const until = Math.min(startMs + (last + 1) * minute, endMs);
  if (peak.endMs === until && peak.parts[peak.parts.length - 1].count !== lastCount) {
    return '窗口完整覆盖第 ' + (last + 1) + ' 段，窗内贡献与该段计入次数不符';
  }
  return null;
}

if (typeof module !== 'undefined') module.exports = windowPeakIssue;
