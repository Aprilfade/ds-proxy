'use strict';

const { randomUUID } = require('node:crypto');
const { normalizeScEventId } = require('./sc-reply-queue');

// SC 人工审核收件箱。只保存短时内存状态，不发送弹幕、不访问网络。
const DEFAULT_LIMIT = 64;
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const MAX_TEXT_LENGTH = 240;
const MAX_DRAFT_LENGTH = 240;

function cleanText(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
    .trim()
    .slice(0, max);
}

function cloneValue(value) {
  return structuredClone(value ?? null);
}

function createScReviewInbox(options = {}) {
  const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? options.limit : DEFAULT_LIMIT;
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TTL_MS;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const isDraftValid = typeof options.isDraftValid === 'function' ? options.isDraftValid : null;
  const entries = new Map();

  function eventKeyOf(item, eventId) {
    const roomId = cleanText(item?.roomId, 64);
    const generation = cleanText(item?.generation, 64);
    if (!roomId || !generation || !eventId) return '';
    return JSON.stringify([roomId, generation, eventId]);
  }

  function contextMatches(entry, context) {
    return String(entry.roomId) === cleanText(context?.roomId, 64) &&
      String(entry.generation) === cleanText(context?.generation, 64);
  }

  function prune(current = now()) {
    for (const [key, entry] of entries) {
      if (!Number.isFinite(entry.createdAt) || current - entry.createdAt >= ttlMs) entries.delete(key);
    }
  }

  function snapshot(entry) {
    if (!entry) return null;
    return {
      key: entry.key,
      roomId: entry.roomId,
      generation: entry.generation,
      eventId: entry.eventId,
      createdAt: entry.createdAt,
      status: entry.status,
      confirmRevision: entry.confirmRevision,
      reopened: entry.reopened === true,
      prompt: entry.prompt,
      draft: entry.draft,
      intent: entry.intent,
      reference: entry.reference,
      lookup: cloneValue(entry.lookup),
      verification: cloneValue(entry.verification)
    };
  }

  function add(item = {}) {
    const current = now();
    prune(current);
    const eventId = normalizeScEventId(item?.eventId);
    const eventKey = eventKeyOf(item, eventId);
    if (!eventKey) return { accepted: false, reason: 'invalid' };
    // 事件标识只用于去重。重新入审必须换操作键，避免旧请求命中新草稿。
    for (const existing of entries.values()) {
      if (existing.eventKey === eventKey) {
        return { accepted: false, reason: 'duplicate', key: existing.key, item: snapshot(existing) };
      }
    }
    if (entries.size >= limit) return { accepted: false, reason: 'full' };
    const key = randomUUID();
    const entry = {
      key,
      eventKey,
      roomId: cleanText(item.roomId, 64),
      generation: cleanText(item.generation, 64),
      eventId,
      createdAt: current,
      status: 'pending',
      confirmRevision: 0,
      prompt: cleanText(item.prompt, MAX_TEXT_LENGTH),
      draft: cleanText(item.draft, MAX_DRAFT_LENGTH),
      intent: cleanText(item.intent, 32),
      reference: cleanText(item.reference, 32),
      lookup: cloneValue(item.lookup),
      verification: cloneValue(item.verification)
    };
    entries.set(key, entry);
    return { accepted: true, key, item: snapshot(entry) };
  }

  function list(context = {}, includeClosed = false) {
    prune();
    const result = [];
    for (const entry of entries.values()) {
      if (!contextMatches(entry, context)) continue;
      if (!includeClosed && entry.status !== 'pending') continue;
      result.push(snapshot(entry));
    }
    return result;
  }

  function get(key, context = {}) {
    prune();
    const entry = entries.get(String(key || ''));
    return entry && contextMatches(entry, context) ? snapshot(entry) : null;
  }

  function update(key, context = {}, patch = {}, { forConfirmation = false } = {}) {
    prune();
    const entry = entries.get(String(key || ''));
    if (!entry || !contextMatches(entry, context)) return { ok: false, reason: 'not-found' };
    if (entry.status !== 'pending') return { ok: false, reason: 'closed', item: snapshot(entry) };
    if (Object.hasOwn(patch, 'draft')) {
      // 清理后再校验，失败时保留原稿和待审状态。
      const draft = typeof patch.draft === 'string' ? cleanText(patch.draft, MAX_DRAFT_LENGTH) : '';
      if (!draft || (isDraftValid && !isDraftValid(draft))) return { ok: false, reason: 'invalid-draft' };
      entry.draft = draft;
      // 独立保存使其他窗口的旧操作失效。确认附带的正文沿用本次版本，退回待审时再升版。
      if (!forConfirmation) entry.confirmRevision++;
    }
    return { ok: true, item: snapshot(entry) };
  }

  function close(key, context, status) {
    prune();
    const entry = entries.get(String(key || ''));
    if (!entry || !contextMatches(entry, context)) return { ok: false, reason: 'not-found' };
    if (entry.status !== 'pending') return { ok: false, reason: 'closed', item: snapshot(entry) };
    entry.status = status;
    return { ok: true, item: snapshot(entry) };
  }

  function reopen(key, context, queuedRevision) {
    prune();
    const entry = entries.get(String(key || ''));
    if (!entry || !contextMatches(entry, context)) return { ok: false, reason: 'not-found' };
    if (entry.status !== 'confirmed') return { ok: false, reason: 'not-confirmed', item: snapshot(entry) };
    // 满队拒绝或排队失效后递增确认版本，旧请求不能再次操作恢复稿。
    if (queuedRevision !== undefined) {
      if (entry.confirmRevision !== queuedRevision) return { ok: false, reason: 'stale' };
      entry.confirmRevision++;
    }
    entry.reopened = true;
    entry.status = 'pending';
    return { ok: true, item: snapshot(entry) };
  }

  function clear(context) {
    if (!context) {
      entries.clear();
      return;
    }
    for (const [key, entry] of entries) {
      if (contextMatches(entry, context)) entries.delete(key);
    }
  }

  return {
    add,
    list,
    get,
    update,
    confirm: (key, context) => close(key, context, 'confirmed'),
    skip: (key, context) => close(key, context, 'skipped'),
    reopen,
    clear,
    prune,
    get size() { prune(); return entries.size; },
    get limit() { return limit; },
    get ttlMs() { return ttlMs; }
  };
}

module.exports = { createScReviewInbox, cleanText };
