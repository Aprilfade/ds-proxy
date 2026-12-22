'use strict';

const assert = require('node:assert/strict');
const { replaceCheckpointBlock } = require('../checkpoint-room-block');

const blocked = new Set();
assert.equal(replaceCheckpointBlock(blocked, 'room-A', true), 1);
assert.deepEqual([...blocked], ['room-A']);

// 房间切换后只保留新房间的阻断状态，旧房间 ID 不会随运行时间累积。
assert.equal(replaceCheckpointBlock(blocked, 'room-B', false), 0);
assert.deepEqual([...blocked], []);

// 新房间恢复失败时只记录当前房间；再次切换后旧阻断标记被替换。
assert.equal(replaceCheckpointBlock(blocked, 'room-B', true), 1);
assert.deepEqual([...blocked], ['room-B']);
assert.equal(replaceCheckpointBlock(blocked, 'room-C', true), 1);
assert.deepEqual([...blocked], ['room-C']);

// 空房间号不能制造无效阻断项。
assert.equal(replaceCheckpointBlock(blocked, '', true), 0);
assert.equal(blocked.size, 0);

console.log('✓ 检查点阻断状态：切房替换、单房间上限与空 ID 防护');
