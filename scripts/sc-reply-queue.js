'use strict';

// 队列和待审箱共用标识规则。截断或替换控制字符可能让不同事件指向同一份稿件。
function normalizeScEventId(value) {
  const id = String(value || '');
  if (id.length > 128 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(id)) return '';
  return id.trim();
}

// SC 回复只在本进程内短暂排队，不负责发送，也不访问网络。
function createScReplyQueue(options = {}) {
  const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? options.limit : 16;
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : 45000;
  const dedupeTtlMs = Number.isFinite(options.dedupeTtlMs) && options.dedupeTtlMs > 0
    ? options.dedupeTtlMs
    : 10 * 60 * 1000;
  const dedupeMax = Number.isSafeInteger(options.dedupeMax) && options.dedupeMax > 0 ? options.dedupeMax : 256;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const pending = [];
  const seen = new Map();

  function prune(current = now()) {
    for (const [key, at] of seen) {
      if (!Number.isFinite(at) || current - at >= dedupeTtlMs) seen.delete(key);
    }
    for (let i = pending.length - 1; i >= 0; i--) {
      if (!Number.isFinite(pending[i].enqueuedAt) || current - pending[i].enqueuedAt >= ttlMs) pending.splice(i, 1);
    }
  }

  function makeKey(item, eventId = normalizeScEventId(item?.eventId)) {
    const roomId = String(item?.roomId || '').trim();
    if (!roomId || !eventId) return '';
    // 重连、切回同房和重复开播通知均可能重放同一事件。代次只用于投递校验。
    return JSON.stringify([roomId, eventId]);
  }

  function enqueue(item) {
    const current = now();
    prune(current);
    const eventId = normalizeScEventId(item?.eventId);
    const key = makeKey(item, eventId);
    if (!key) return { accepted: false, reason: 'invalid' };
    if (seen.has(key)) return { accepted: false, reason: 'duplicate', key };
    if (seen.size >= dedupeMax) return { accepted: false, reason: 'full' };
    // 满队列的留言也会展示并记入豁免，重放时不能再次展示或在腾出位置后补发。
    seen.set(key, current);
    if (pending.length >= limit) return { accepted: false, reason: 'full' };
    pending.push({ ...item, eventId, key, enqueuedAt: current });
    return { accepted: true, key, size: pending.length };
  }

  function takeNext(context) {
    const current = now();
    prune(current);
    const roomId = String(context?.roomId || '');
    const generation = String(context?.generation ?? '');
    const index = pending.findIndex(item => String(item.roomId) === roomId &&
      String(item.generation) === generation);
    if (index >= 0) {
      return pending.splice(index, 1)[0];
    }
    return null;
  }

  function clearPending() {
    pending.length = 0;
  }

  function hasSeen(item) {
    prune();
    return seen.has(makeKey(item));
  }

  return {
    enqueue,
    takeNext,
    hasSeen,
    clearPending,
    clear() { clearPending(); seen.clear(); },
    prune,
    get size() { return pending.length; },
    get limit() { return limit; },
    get ttlMs() { return ttlMs; }
  };
}

module.exports = { createScReplyQueue, normalizeScEventId };
