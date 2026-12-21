'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const helperStart = source.indexOf('function isCurrentWsSocket(');
const helperEnd = source.indexOf('\\n}', helperStart) + 2;
assert.ok(helperStart >= 0 && helperEnd > helperStart, '必须定义 WebSocket socket 代次校验函数');
const helperSource = source.slice(helperStart, helperEnd);
const isCurrentWsSocket = new vm.Script('(' + helperSource + ')').runInNewContext({});

assert.equal(isCurrentWsSocket(8, 8, 3, 3, false), true);
assert.equal(isCurrentWsSocket(8, 9, 3, 3, false), false);
assert.equal(isCurrentWsSocket(8, 8, 2, 3, false), false);
assert.equal(isCurrentWsSocket(8, 8, 3, 3, true), false);

const start = source.indexOf('async function connectDanmuWs()');
const end = source.indexOf('async function startDanmuWatch()', start);
assert.ok(start >= 0 && end > start);
const connect = source.slice(start, end);
assert.ok(connect.includes('const myGeneration = roomGeneration'));
assert.ok(connect.includes('const isCurrentSocket = () => isCurrentWsSocket('));
assert.ok(!connect.includes('mySeq !== socketSeq') && !connect.includes('mySeq === socketSeq'),
  '连接事件不得只检查 socket 序号而遗漏房间代次');

for (const handler of ['socket.onopen', 'socket.onmessage', 'socket.onerror', 'socket.onclose']) {
  const index = connect.indexOf(handler);
  assert.ok(index >= 0, '缺少事件处理器: ' + handler);
  const section = connect.slice(index, Math.min(connect.length, index + 1800));
  assert.ok(section.includes('isCurrentSocket()'), handler + ' 必须检查 socket/room generation');
}
assert.ok(connect.includes('if (isCurrentSocket() && !authOk) scheduleReconnect(\'danmu auth response timeout\''),
  '认证超时回调必须检查 socket/room generation');
assert.ok(connect.includes('if (isCurrentSocket()) scheduleReconnect(\'heartbeat pong timeout\''),
  '心跳超时回调必须检查 socket/room generation');

console.log('✓ WebSocket 事件回调同时校验 socket 序号、房间代次和退出状态');
