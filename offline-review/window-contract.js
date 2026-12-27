'use strict';

// 只校验匿名场次汇总中的连续 60 秒窗口，不读取事件、身份或场次编号。
const WINDOW_MS = 60000;

function nonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validTime(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= Date.UTC(2100, 0, 1);
}

function fail(reason) {
  return { ok: false, reason };
}

/**
 * 核对连续窗口是否能由同一场次的分钟汇总解释。
 * parts 只记录窗口内有贡献的分钟，因此允许少于覆盖范围的分钟，
 * 但下标必须严格递增，且每段贡献不能超过对应分钟的校正后次数。
 */
function inspectWindow(window, session) {
  if (window === null) return { ok: true, covered: [] };
  if (!session || typeof session !== 'object' || !Array.isArray(session.minutes)) {
    return fail('场次分钟汇总缺失');
  }
  const totalCount = session.stats?.count;
  if (!nonNegativeInteger(totalCount)) return fail('场次校正后总分母缺失');
  if (!window || typeof window !== 'object' || Array.isArray(window)
    || !validTime(window.startMs) || !validTime(window.endMs)
    || window.endMs - window.startMs !== WINDOW_MS
    || !validTime(session.startMs) || !validTime(session.endMs)
    || session.endMs <= session.startMs
    || window.startMs < session.startMs || window.endMs > session.endMs
    || !nonNegativeInteger(window.count) || window.count === 0
    || window.count > totalCount
    || !Array.isArray(window.parts) || window.parts.length === 0
    || window.parts.length > 2) {
    return fail('连续窗口边界或计数无效');
  }

  const startIndex = Math.floor((window.startMs - session.startMs) / WINDOW_MS);
  const endIndex = Math.floor((window.endMs - 1 - session.startMs) / WINDOW_MS);
  if (startIndex < 0 || endIndex >= session.minutes.length || endIndex < startIndex) {
    return fail('连续窗口覆盖范围超出分钟汇总');
  }
  if (!session.peak || !nonNegativeInteger(session.peak.count) || session.peak.count === 0) {
    return fail('固定分段峰值缺失');
  }

  let total = 0;
  let previous = -1;
  const covered = [];
  for (const part of window.parts) {
    if (!part || typeof part !== 'object' || Array.isArray(part)
      || !nonNegativeInteger(part.index) || !nonNegativeInteger(part.count)
      || part.count === 0 || part.index < startIndex || part.index > endIndex
      || part.index <= previous) {
      return fail('连续窗口贡献段未落在窗口内或顺序无效');
    }
    const bucket = session.minutes[part.index];
    if (!bucket || !nonNegativeInteger(bucket.count) || part.count > bucket.count) {
      return fail('连续窗口贡献超过对应分钟分母');
    }
    total += part.count;
    if (!Number.isSafeInteger(total)) return fail('连续窗口贡献溢出');
    previous = part.index;
    covered.push(part.index);
  }
  if (total !== window.count) return fail('连续窗口贡献与窗口计数不一致');
  const fixedPeak = session.peak.count;
  if (window.count < fixedPeak) {
    return fail('连续窗口峰值低于固定分段峰值');
  }
  return { ok: true, covered };
}

if (typeof module !== 'undefined') module.exports = { inspectWindow, WINDOW_MS };
