'use strict';

function createPendingTaskDedupe() {
  const pending = new Set();

  function enqueue(key, enqueueTask) {
    if (typeof enqueueTask !== 'function') throw new TypeError('enqueueTask 必须是函数');
    const normalized = String(key ?? '').trim();
    // 空键只跳过去重，仍把函数交给队列执行。
    if (!normalized) return enqueueTask(task => task);
    if (pending.has(normalized)) return false;

    pending.add(normalized);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      pending.delete(normalized);
    };

    try {
      const accepted = enqueueTask(task => async (...args) => {
        release();
        return task(...args);
      });
      if (!accepted) release();
      return accepted;
    } catch (error) {
      release();
      throw error;
    }
  }

  return {
    enqueue,
    clear() { pending.clear(); },
    has(key) { return pending.has(String(key ?? '').trim()); },
    get size() { return pending.size; }
  };
}

module.exports = { createPendingTaskDedupe };
