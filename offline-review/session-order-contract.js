'use strict';

// 只核对匿名场次的时间排序。重叠场次仍按各自观察时长分别计入。
const ORDER_LIMIT = 32;
const TIME_LIMIT = Date.UTC(2100, 0, 1);

function fail(reason) {
  return { ok: false, reason };
}

function validTime(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= TIME_LIMIT;
}

/**
 * 核对结果数组是否按场次起点非递减排列。
 * 只读取 startMs/endMs，不读取编号、事件、原文或附注。
 */
function inspectSessionOrder(sessions) {
  if (!Array.isArray(sessions)) return fail('场次列表缺失');
  if (sessions.length > ORDER_LIMIT) return fail('场次数量超过离线上限');

  let previousStart = null;
  for (const session of sessions) {
    if (!session || typeof session !== 'object' || Array.isArray(session)
      || !validTime(session.startMs) || !validTime(session.endMs)
      || session.endMs <= session.startMs) {
      return fail('场次时间区间无效');
    }
    if (previousStart !== null && session.startMs < previousStart) {
      return fail('场次结果未按开场时间排序');
    }
    previousStart = session.startMs;
  }
  return { ok: true, count: sessions.length };
}

if (typeof module !== 'undefined') module.exports = { inspectSessionOrder, ORDER_LIMIT };
