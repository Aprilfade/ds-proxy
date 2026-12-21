'use strict';

function createReportRetryController(options = {}) {
  const setTimer = options.setTimeout || setTimeout;
  const clearTimer = options.clearTimeout || clearTimeout;
  const baseDelayMs = Number.isFinite(options.baseDelayMs) && options.baseDelayMs > 0
    ? options.baseDelayMs : 1000;
  const maxDelayMs = Number.isFinite(options.maxDelayMs) && options.maxDelayMs >= baseDelayMs
    ? options.maxDelayMs : 5 * 60 * 1000;
  let timer = null;
  let attempts = 0;

  return {
    schedule(target, callback) {
      if (timer !== null) return false;
      if (typeof callback !== 'function') throw new TypeError('重试回调必须是函数');
      const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** Math.min(attempts, 16)));
      attempts++;
      timer = setTimer(() => {
        timer = null;
        callback(target);
      }, delay);
      if (timer && typeof timer.unref === 'function') timer.unref();
      return delay;
    },
    cancel() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      attempts = 0;
    },
    get pending() { return timer !== null; },
    get attemptCount() { return attempts; }
  };
}

module.exports = { createReportRetryController };
