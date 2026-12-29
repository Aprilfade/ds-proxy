'use strict';

const { setPendingEcho, consumePendingEcho } = require('./pending-echo-cache');

function checkRoomId(roomId) {
  if (typeof roomId !== 'string' || !roomId.trim()) {
    throw new TypeError('roomId 必须是非空白字符串');
  }
}

function createRoomCache({ maxRooms = Infinity, idleMs = Infinity, now = () => Date.now() } = {}) {
  if (maxRooms !== Infinity && (!Number.isSafeInteger(maxRooms) || maxRooms < 1)) {
    throw new RangeError('maxRooms 必须是正安全整数或 Infinity');
  }
  if (idleMs !== Infinity && (!Number.isFinite(idleMs) || idleMs <= 0)) {
    throw new RangeError('idleMs 必须是正毫秒数或 Infinity');
  }
  if (typeof now !== 'function') throw new TypeError('now 必须是函数');

  const rooms = new Map();
  let latest = -Infinity;

  function readClock() {
    const time = now();
    if (!Number.isFinite(time)) throw new RangeError('时钟必须返回有限毫秒数');
    return time;
  }

  function clearRoom(roomId) {
    checkRoomId(roomId);
    const room = rooms.get(roomId);
    if (!room) return false;
    // 清空旧表，让正在读取记录的外层操作也能识别整房淘汰。
    room.map.clear();
    return rooms.delete(roomId);
  }

  // 只在有效写入或命中后移到队尾，同一毫秒也按操作顺序排列。
  function touch(roomId, room) {
    room.activeAt = latest;
    rooms.delete(roomId);
    rooms.set(roomId, room);
  }

  function sweepIdle() {
    if (idleMs === Infinity) return 0;
    return removeIdle(readClock());
  }

  function removeIdle(time) {
    // 仅空闲计时防回拨，使队首始终最早到期，不必扫描后面的活跃房间。
    latest = Math.max(latest, time);
    let removed = 0;
    for (const [id, room] of rooms) {
      if (latest - room.activeAt < idleMs) break;
      clearRoom(id);
      removed++;
    }
    return removed;
  }

  function consume(roomId, text, at, ttlMs) {
    checkRoomId(roomId);
    const time = idleMs !== Infinity || at === undefined ? readClock() : undefined;
    if (idleMs !== Infinity) removeIdle(time);
    const room = rooms.get(roomId);
    if (!room) return { matched: null, expired: [] };
    try {
      const result = consumePendingEcho(room.map, text, at === undefined ? time : at, ttlMs);
      if (result.matched && room.map.size && rooms.get(roomId) === room) touch(roomId, room);
      return result;
    } finally {
      // 读取记录时可能重入清房并重建同名房间。
      if (!room.map.size && rooms.get(roomId) === room) rooms.delete(roomId);
    }
  }

  return {
    set(roomId, key, value, maxEntries) {
      checkRoomId(roomId);
      // 与原模块同样规范化，空键或转换失败不能挤掉已有房间。
      const normalizedKey = String(key || '');
      if (!normalizedKey) return [];
      sweepIdle();
      const room = rooms.get(roomId) ?? { map: new Map() };
      const evicted = setPendingEcho(room.map, normalizedKey, value, maxEntries);
      if (!rooms.has(roomId) && rooms.size === maxRooms) clearRoom(rooms.keys().next().value);
      touch(roomId, room);
      return evicted;
    },
    consume,
    takeExpired(roomId, at, ttlMs) { return consume(roomId, undefined, at, ttlMs).expired; },
    clearRoom,
    sweepIdle,
    get roomCount() { return rooms.size; }
  };
}

module.exports = { createRoomCache };
