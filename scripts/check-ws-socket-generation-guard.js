'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const helperMatch = source.match(/function isCurrentWsSocket\\(socketId, currentSocketId, generation, currentGeneration, isShuttingDown\\) \\{[\\s\\S]*?\\n\\}/);
assert.ok(helperMatch, '必须定义 WebSocket socket 代次校验函数');
const isCurrentWsSocket = new vm.Script('(' + helperMatch[0] + ')').runInNewContext({});

assert.equal(isCurrentWsSocket(8, 8, 3, 3, false), true);
assert.equal(isCurrentWsSocket(8, 9, 3, 3, false), false);
assert.equal(isCurrentWsSocket(8, 8, 2, 3, false), false);
assert.equal(isCurrentWsSocket(8, 8, 3, 3, true), false);

const start = source.indexOf('async function connectDanmuWs()');
const end = source.indexOf('async function startDanmuWatch()', start);
assert.ok(start >= 0 && end > start);
const connect = source.slice(start, end);
assert.match(connect, /const myGeneration = roomGeneration/);
assert.match(connect, /const isCurrentSocket = \\(\\) => isCurrentWsSocket\\(/);
assert.doesNotMatch(connect, /mySeq \\?==? socketSeq/);
for (const handler of ['socket.onopen', 'socket.onmessage', 'socket.onerror', 'socket.onclose']) {
  const index = connect.indexOf(handler);
  assert.ok(index >= 0, '缺少事件处理器: ' + handler);
  const section = connect.slice(index, Math.min(connect.length, index + 1800));
  assert.match(section, /isCurrentSocket\\(\\)/, handler + ' 必须检查 socket/room generation');
}
assert.match(connect, /setTimeout\\(\\(\\) => \\{\\s*if \\(isCurrentSocket\\(\\) && !authOk\\)/);
assert.match(connect, /setTimeout\\(\\(\\) => \\{\\s*if \\(isCurrentSocket\\(\\)\\) scheduleReconnect\\('heartbeat pong timeout'/);

console.log('✓ WebSocket 事件回调同时校验 socket 序号、房间代次和退出状态');
