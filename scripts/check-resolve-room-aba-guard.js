'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const helperStart = source.indexOf('function isCurrentRoomResolution(');
const helperEnd = source.indexOf('\n}', helperStart) + 2;
assert.ok(helperStart >= 0 && helperEnd > helperStart,
  '必须定义 resolveRoom 的房间代次校验函数');
const helperSource = source.slice(helperStart, helperEnd);
const isCurrentRoomResolution = new vm.Script('(' + helperSource + ')').runInNewContext({});

// A→B→A：房间号相同，但旧 A 请求的 generation 已经过期。
assert.equal(isCurrentRoomResolution('A', 1, 'A', 3, false), false,
  'A→B→A 后第一次 A 的延迟响应必须失效');
assert.equal(isCurrentRoomResolution('A', 3, 'A', 3, false), true,
  '第二次 A 的当前请求应允许更新状态');
assert.equal(isCurrentRoomResolution('A', 1, 'B', 2, false), false,
  '切换到 B 后 A 的响应必须失效');
assert.equal(isCurrentRoomResolution('B', 2, 'B', 2, true), false,
  '服务退出后响应不得更新状态');

const start = source.indexOf('async function resolveRoom()');
const end = source.indexOf('// 登录态 cookie', start);
assert.ok(start >= 0 && end > start, '必须定位 resolveRoom 实现');
const resolveRoom = source.slice(start, end);
assert.match(resolveRoom, /const requestedRoomId = String\(ROOM_ID\)/);
assert.match(resolveRoom, /const requestedGeneration = roomGeneration/,
  'resolveRoom 必须在异步请求前捕获房间代次');
assert.match(resolveRoom,
  /isCurrentRoomResolution\(requestedRoomId, requestedGeneration, String\(ROOM_ID\), roomGeneration, shutdownRequested\)/,
  'resolveRoom 回写必须同时验证房间号、代次与退出状态');

console.log('✓ resolveRoom：A→B→A ABA 旧响应隔离通过');
console.log('✓ resolveRoom：普通切房与 shutdown 旧响应隔离通过');
