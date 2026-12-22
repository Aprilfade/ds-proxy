'use strict';

function createPendingUnbanPersistence(options = {}) {
  if (typeof options.write !== 'function') throw new TypeError('write 必须是函数');
  const setTimer = options.setTimeout || setTimeout;
  const clearTimer = options.clearTimeout || clearTimeout;
  const isClosing = typeof options.isClosing === 'function' ? options.isClosing : () => false;
  const onError = typeof options.onError === 'function' ? options.onError : () => {};
  const baseDelayMs = Number.isFinite(options.baseDelayMs) && options.baseDelayMs > 0
    ? options.baseDelayMs : 1000;
  const maxDelayMs = Number.isFinite(options.maxDelayMs) && options.maxDelayMs >= baseDelayMs
    ? options.maxDelayMs : 5 * 60 * 1000;
  let timer = null;
  let attempts = 0;

  function cancel() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    attempts = 0;
  }

  function scheduleRetry() {
    if (timer !== null || isClosing()) return false;
    const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** Math.min(attempts, 16)));
    attempts++;
    timer = setTimer(() => {
      timer = null;
      save();
    }, delay);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return delay;
  }

  function save() {
    try {
      options.write();
      cancel();
      return true;
    } catch (error) {
      onError(error);
      scheduleRetry();
      return false;
    }
  }

  function flush(maxAttempts = 3) {
    cancel();
    const count = Math.max(1, Math.min(10, Math.floor(Number(maxAttempts) || 3)));
    for (let i = 0; i < count; i++) {
      try {
        options.write();
        cancel();
        return true;
      } catch (error) {
        onError(error);
      }
    }
    return false;
  }

  return {
    save,
    flush,
    cancel,
    get pending() { return timer !== null; },
    get attemptCount() { return attempts; }
  };
}

module.exports = { createPendingUnbanPersistence };
