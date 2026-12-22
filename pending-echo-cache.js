'use strict';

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
  if (!(map instanceof Map)) throw new TypeError('map 必须是 Map');
  const expired = [];
  for (const [key, value] of map) {
    const at = Number(value?.at);
    if (!Number.isFinite(at) || now - at >= ttlMs) {
      expired.push({ key, value });
      map.delete(key);
    }
  }
  return expired;
}

module.exports = { setPendingEcho, takeExpiredPendingEcho };
