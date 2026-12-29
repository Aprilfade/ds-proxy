'use strict';

// 每个房间独占一张 Map。每次发送使用独立的非空字符串键，复用键表示更新。
function setPendingEcho(map, key, value, maxEntries = 100) {
  if (!(map instanceof Map)) throw new TypeError('map 必须是 Map');
  const normalizedKey = String(key || '');
  if (!normalizedKey) return [];
  const limit = Number.isFinite(maxEntries) ? Math.max(1, Math.floor(maxEntries)) : 100;

  map.delete(normalizedKey);
  map.set(normalizedKey, value);
  const evicted = [];
  while (map.size > limit) {
    const oldestKey = map.keys().next().value;
    evicted.push({ key: oldestKey, value: map.get(oldestKey) });
    map.delete(oldestKey);
  }
  return evicted;
}

function takeExpiredPendingEcho(map, now = Date.now(), ttlMs = 6000) {
  return consumePendingEcho(map, undefined, now, ttlMs).expired;
}

// 按写入顺序消费第一条正文完全相同的有效记录，同时返回本次清出的过期项供统计。
function consumePendingEcho(map, text, now = Date.now(), ttlMs = 6000) {
  if (!(map instanceof Map)) throw new TypeError('map 必须是 Map');
  const expired = [];
  let matched = null;
  const canMatch = typeof text === 'string' && text.length > 0;
  // 读取 at 或 text 时可能重入写入。只处理开始时的记录，删除前再核对当前值。
  for (const [key, value] of [...map]) {
    const at = Number(value?.at);
    const isExpired = !Number.isFinite(at) || now - at >= ttlMs;
    if (!isExpired && (!canMatch || matched || value?.text !== text)) continue;
    if (!Object.is(map.get(key), value)) continue;
    map.delete(key);
    if (isExpired) expired.push({ key, value });
    else matched = { key, value };
  }
  return { matched, expired };
}

module.exports = { setPendingEcho, takeExpiredPendingEcho, consumePendingEcho };
