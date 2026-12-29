'use strict';

const { createHash } = require('node:crypto');
const { createRoomCache } = require('../room-cache');

const MAX_PENDING = 100;
const TTL_MS = 6000;

// 只识别行首的单个提及。保留对象，避免把两个不同昵称的同文互相核销。
function splitMention(text) {
  const prefix = /^[@＠]([^\s@＠:：,，]+)(?:[ \t\u00a0\u3000]*[:：,，][ \t\u00a0\u3000]*|[ \t\u00a0\u3000]+)/u.exec(text);
  if (prefix) {
    const body = text.slice(prefix[0].length);
    if (body.trim() && !/^[@＠]/u.test(body)) return { name: prefix[1], body };
  }
  return { name: null, body: text };
}

function createEcho({ now = Date.now, onExpired = () => {} } = {}) {
  if (typeof now !== 'function' || typeof onExpired !== 'function') {
    throw new TypeError('now 和 onExpired 必须是函数');
  }
  const cache = createRoomCache();
  const rooms = new Map();
  let sequence = 0;

  function begin(ctx) {
    const { roomId, generation } = ctx ?? {};
    if (typeof roomId !== 'string' || !roomId.trim() ||
        !Number.isSafeInteger(generation) || generation < 0) {
      throw new TypeError('需要非空 roomId 和非负整数 generation');
    }
    if (rooms.get(roomId)?.generation > generation) return null;
    const time = now();
    if (!Number.isFinite(time)) throw new RangeError('now 必须返回有限毫秒数');
    // 取时可能重入。旧事件不得清理、写入或匹配新代。
    let room = rooms.get(roomId);
    if (room && room.generation > generation) return null;
    if (!room || generation > room.generation) {
      cache.clearRoom(roomId);
      room = { generation, at: time, mentions: new Map() };
      rooms.set(roomId, room);
    }
    const at = room.at = Math.max(room.at, time);
    // 写入前清过期，防止刚到期的队首被当作容量淘汰。
    const expired = cache.takeExpired(roomId, at, TTL_MS);
    for (const { key } of expired) room.mentions.delete(key);
    return { roomId, generation, at, mentions: room.mentions, expired };
  }

  // 完成本次缓存变更后才通知。诊断失败不回滚核销，也不阻断下一笔通知。
  async function notify(event) {
    try { await onExpired(event); } catch { /* 诊断由接入方处理，不重发回复。 */ }
  }

  function report({ roomId, generation, expired }) {
    for (const { key, value } of expired) {
      notify(Object.freeze({ roomId, generation, id: key, at: value.at, digest: value.digest }));
    }
    return expired.length;
  }

  function sent(ctx, text, auditText) {
    if (typeof text !== 'string' || !text.trim() ||
        (auditText !== undefined && typeof auditText !== 'string')) {
      throw new TypeError('需要非空回复正文，auditText 可省略或传字符串');
    }
    const state = begin(ctx);
    if (!state) return null;
    const id = String(++sequence);
    const digest = createHash('sha256').update(auditText ?? text).digest('hex');
    // 缓存以唯一编号核销，提及索引按登记顺序选择一笔。两处共用同一淘汰结果。
    const [evicted] = cache.set(state.roomId, id, { at: state.at, text: id, digest }, MAX_PENDING);
    if (evicted) state.mentions.delete(evicted.key);
    state.mentions.set(id, splitMention(text));
    report(state);
    return Object.freeze({ id, evictedId: evicted?.key ?? null });
  }

  function seen(ctx, text) {
    if (typeof text !== 'string' || !text.trim()) return false;
    const state = begin(ctx);
    if (!state) return false;
    const { name, body } = splitMention(text);
    let candidate;
    for (const [id, entry] of state.mentions) {
      if (entry.body !== body) continue;
      // 已知对象时优先同名。回显省略提及时按发送顺序取第一笔。
      if (!name || entry.name === name) {
        candidate = id;
        break;
      }
      if (!entry.name) candidate ??= id;
    }
    const matched = candidate && cache.consume(state.roomId, candidate, state.at, TTL_MS).matched;
    if (matched) state.mentions.delete(matched.key);
    report(state);
    return Boolean(matched);
  }

  function expire(ctx) {
    const state = begin(ctx);
    return state ? report(state) : 0;
  }

  return { sent, seen, expire };
}

module.exports = { createEcho };
