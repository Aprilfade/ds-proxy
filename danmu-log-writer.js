'use strict';

function createBoundedDanmuLogWriter({ appendFileSync, maxPending = 256, onError = () => {} } = {}) {
  if (typeof appendFileSync !== 'function') throw new TypeError('appendFileSync 必须是函数');
  const limit = Number.isFinite(maxPending) ? Math.max(1, Math.floor(maxPending)) : 256;
  const pending = [];
  let lastError = null;

  function flush() {
    while (pending.length) {
      const file = pending[0].file;
      let end = 1;
      while (end < pending.length && pending[end].file === file) end++;
      const batch = pending.slice(0, end).map(item => item.line).join('');
      try {
        appendFileSync(file, batch, { encoding: 'utf8' });
        pending.splice(0, end);
        lastError = null;
      } catch (error) {
        lastError = error;
        try { onError(error); } catch (_) {}
        return false;
      }
    }
    return true;
  }

  function append(file, line) {
    if (typeof file !== 'string' || !file || typeof line !== 'string') {
      throw new TypeError('file 和 line 必须是非空路径及字符串');
    }
    if (pending.length >= limit && !flush()) return false;
    pending.push({ file, line });
    // 在容量边界同步落盘，避免把背压转移成无界的异步回调队列。
    if (pending.length >= limit) return flush();
    return true;
  }

  return {
    append,
    flush,
    get pendingCount() { return pending.length; },
    get maxPending() { return limit; },
    get lastError() { return lastError; }
  };
}

module.exports = { createBoundedDanmuLogWriter };
