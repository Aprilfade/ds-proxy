'use strict';

function replaceCheckpointBlock(blockedRooms, roomId, blocked) {
  if (!(blockedRooms instanceof Set)) throw new TypeError('blockedRooms 必须是 Set');
  blockedRooms.clear();
  const key = String(roomId ?? '').trim();
  if (blocked && key) blockedRooms.add(key);
  return blockedRooms.size;
}

module.exports = { replaceCheckpointBlock };
