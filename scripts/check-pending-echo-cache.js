'use strict';

const assert = require('node:assert/strict');
const { setPendingEcho, takeExpiredPendingEcho } = require('../pending-echo-cache');

const cache = new Map();
for (let i = 0; i < 100; i++) {
  setPendingEcho(cache, `message-${i}`, { at: 1000 + i, text: `message-${i}` }, 100);
}
assert.equal(cache.size, 100);

// 超过目标容量时必须立即淘汰最旧项，不能因为它们尚未过期而继续增长。
const evicted = setPendingEcho(cache, 'message-100', { at: 1100, text: 'message-100' }, 100);
assert.equal(cache.size, 100);
assert.equal(evicted.length, 1);
assert.equal(evicted[0].key, 'message-0');
assert.equal(cache.has('message-0'), false);
assert.equal(cache.has('message-100'), true);

// 更新已有 key 会刷新其 LRU 位置，不应误删该项。
setPendingEcho(cache, 'message-1', { at: 1200, text: 'updated' }, 100);
const nextEvicted = setPendingEcho(cache, 'message-101', { at: 1201, text: 'message-101' }, 100);
assert.equal(nextEvicted[0].key, 'message-2');
assert.equal(cache.get('message-1').text, 'updated');

// 到期清理仍返回被移除的记录，供现有“未回显”统计与日志使用。
const expired = takeExpiredPendingEcho(cache, 8000, 6000);
assert.ok(expired.length > 0);
assert.ok(expired.every(entry => 8000 - entry.value.at >= 6000));
assert.ok([...cache.values()].every(entry => 8000 - entry.at < 6000));
assert.ok(cache.size <= 100);

console.log('✓ 弹幕回显缓存：硬容量上限、最旧项淘汰、LRU 更新与 TTL 清理');
