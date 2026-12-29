'use strict';

const timers = require('node:timers/promises');
const { MAX_TIMER_MS, withDrainTimeout } = require('./drain-timeout');

async function persistCheckpointWithRetry(persist, options = {}) {
  if (typeof persist !== 'function') throw new TypeError('persist 必须是函数');
  const maxAttempts = Number.isInteger(options.maxAttempts) && options.maxAttempts > 0
    ? options.maxAttempts : 4;
  const delaysMs = Array.isArray(options.delaysMs) ? options.delaysMs : [250, 500, 1000];
  return withDrainTimeout(async (signal, checkDeadline) => {
    const wait = options.wait || (ms => timers.setTimeout(ms, undefined, { signal }));
    // 退避或保存可能先于已到期的总计时器返回，沿用首次退出的截止时间。
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      checkDeadline?.();
      if (signal.aborted) return false;
      let saved = false;
      try {
        saved = await persist();
      } catch {
        // 保存抛错或拒绝与返回 false 共用同一重试预算。
      }
      checkDeadline?.();
      if (signal.aborted) return false;
      if (saved) return true;
      if (attempt === maxAttempts) return false;
      const delay = Number.isFinite(delaysMs[attempt - 1]) && delaysMs[attempt - 1] >= 0
        ? Math.min(delaysMs[attempt - 1], MAX_TIMER_MS) : 250;
      try {
        await wait(delay);
      } catch {
        checkDeadline?.();
        return false;
      }
    }
    return false;
  }, options);
}

module.exports = { persistCheckpointWithRetry };
