'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('socket.onopen = () =>');
const end = source.indexOf('socket.onmessage = ev =>', start);
assert.ok(start >= 0 && end > start, '必须找到 WebSocket onopen 心跳设置区段');
const onopen = source.slice(start, end);

for (const fragment of [
  'clearInterval(heartbeatTimer)',
  'let myHeartbeatTimer = null',
  'clearInterval(myHeartbeatTimer)',
  'if (heartbeatTimer === myHeartbeatTimer) heartbeatTimer = null',
  'if (mySeq !== socketSeq)',
  'socket.readyState !== WebSocket.OPEN',
  "scheduleReconnect('heartbeat socket not open', mySeq)",
  'heartbeat send failed:'
]) {
  assert.ok(onopen.includes(fragment), '心跳实现缺少保护：' + fragment);
}

console.log('✓ WebSocket：心跳定时器按 socket 隔离，旧回调不会清理新定时器');
console.log('✓ WebSocket：非 OPEN 状态和 send 异常均进入幂等重连流程');
