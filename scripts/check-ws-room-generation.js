'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const helperMatch = source.match(/function isCurrentWsAttempt\(attemptSeq, currentAttemptSeq, generation, currentGeneration, isShuttingDown, enabled\) \{[\s\S]*?\n\}/);
assert.ok(helperMatch, '必须定义 WebSocket 异步连接代次校验函数');
const isCurrentWsAttempt = new vm.Script(
  '(' + helperMatch[0] + ')'
).runInNewContext({});

assert.equal(isCurrentWsAttempt(4, 4, 2, 2, false, true), true,
  '当前房间、当前连接准备流程且监听启用时应允许继续');
assert.equal(isCurrentWsAttempt(3, 4, 2, 2, false, true), false,
  '较早发起的连接准备流程不得覆盖较新的连接');
assert.equal(isCurrentWsAttempt(4, 4, 1, 2, false, true), false,
  '切换房间后旧房间的连接准备流程必须失效');
assert.equal(isCurrentWsAttempt(4, 4, 2, 2, true, true), false,
  '服务关闭后未完成的连接准备流程必须失效');
assert.equal(isCurrentWsAttempt(4, 4, 2, 2, false, false), false,
  '监听关闭后未完成的连接准备流程必须失效');

const resolveRoom = source.slice(source.indexOf('async function resolveRoom()'),
  source.indexOf('// 登录态 cookie', source.indexOf('async function resolveRoom()')));
assert.match(resolveRoom, /const requestedRoomId = String\(ROOM_ID\)/,
  'resolveRoom 必须在请求前固定房间号');
assert.match(resolveRoom, /const requestedGeneration = roomGeneration/,
  'resolveRoom 必须捕获请求发起时的房间代次');
assert.match(resolveRoom, /isCurrentRoomResolution\(requestedRoomId, requestedGeneration, String\(ROOM_ID\), roomGeneration, shutdownRequested\)/,
  '过期房间响应必须同时校验房间号、代次和退出状态，避免 ABA 回写');

const connect = source.slice(source.indexOf('async function connectDanmuWs()'),
  source.indexOf('async function startDanmuWatch()'));
assert.match(connect, /const myGeneration = roomGeneration/,
  '连接准备必须捕获房间代次');
assert.match(connect, /const myAttempt = \+\+connectAttemptSeq/,
  '连接准备必须分配单调请求序号');
assert.match(connect, /if \(!isCurrentAttempt\(\) \|\| !realRoomId\) return;/,
  'resolveRoom 返回后必须校验当前尝试及有效房间号');
assert.match(connect, /if \(!isCurrentAttempt\(\) \|\| !danmuInfo\) return;/,
  'fetchDanmuInfo 返回后必须校验当前尝试及有效响应');

const switchRoom = source.slice(source.indexOf('async function switchRoom('),
  source.indexOf('// 房间历史', source.indexOf('async function switchRoom(')));
assert.match(switchRoom, /const switchGeneration = \+\+roomGeneration/,
  '切换房间时必须递增代次');
assert.match(switchRoom, /if \(switchGeneration !== roomGeneration \|\| shutdownRequested\) return;/,
  '旧房间切换流程返回后不得更新新房间状态');

console.log('✓ WebSocket：过期连接尝试、房间切换与退出代次边界通过');
console.log('✓ WebSocket：resolveRoom 旧响应隔离及两个异步准备边界校验通过');
