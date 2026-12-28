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
  // 未读到原队列时，空内存不能作为可写的队列。未配置恢复步骤的调用方沿用原行为。
  let ready = typeof options.restore !== 'function';
  let restoreStarted = false;

  function cancel() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    attempts = 0;
  }

  function scheduleRetry(action) {
    if (timer !== null || isClosing()) return false;
    const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** Math.min(attempts, 16)));
    attempts++;
    timer = setTimer(() => {
      timer = null;
      action();
    }, delay);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return delay;
  }

  function restore() {
    if (ready || isClosing()) return ready;
    const retry = restoreStarted;
    restoreStarted = true;
    try {
      options.restore(retry);
      ready = true;
      cancel();
      return true;
    } catch (error) {
      onError(error, 'restore');
      scheduleRetry(restore);
      return false;
    }
  }

  function save() {
    if (!ready) return false;
    try {
      options.write();
      cancel();
      return true;
    } catch (error) {
      onError(error);
      scheduleRetry(save);
      return false;
    }
  }

  function flush(maxAttempts = 3) {
    cancel();
    // 隔离测试模式完全跳过恢复，也不能在关闭时新建或覆盖队列。
    if (!ready) return !restoreStarted;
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
    restore,
    save,
    flush,
    cancel,
    get ready() { return ready; },
    get pending() { return timer !== null; },
    get attemptCount() { return attempts; }
  };
}

module.exports = { createPendingUnbanPersistence };
