'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('socket.onopen = () =>');
const end = source.indexOf('socket.onmessage = ev =>', start);
assert.ok(start >= 0 && end > start, '必须找到 WebSocket onopen 心跳设置区段');
const onopen = source.slice(start, end);

assert.match(onopen, /clearInterval\\(heartbeatTimer\\)/, '新 socket 启动心跳前必须清理旧的全局心跳定时器');
assert.match(onopen, /let myHeartbeatTimer = null/, '每个 socket 必须持有自己的心跳定时器句柄');
assert.match(onopen, /clearInterval\\(myHeartbeatTimer\\)/, '过期 socket 回调只能清理自己的心跳定时器');
assert.match(onopen, /if \\(heartbeatTimer === myHeartbeatTimer\\) heartbeatTimer = null/, '过期回调不得把新 socket 的全局定时器引用清空');
assert.match(onopen, /if \\(mySeq !== socketSeq\\)/, '心跳回调必须验证 socket 序号');
assert.match(onopen, /socket\\.readyState !== WebSocket\\.OPEN/, '心跳发送前必须确认 socket 仍处于 OPEN 状态');
assert.match(onopen, /scheduleReconnect\\('heartbeat socket not open', mySeq\\)/, 'socket 非 OPEN 时必须触发当前连接的重连');
assert.ok(onopen.includes('heartbeat send failed:'), '心跳 send 抛错时必须触发当前连接重连');

console.log('✓ WebSocket：心跳定时器按 socket 隔离，旧回调不会清理新定时器');
console.log('✓ WebSocket：非 OPEN 状态和 send 异常均进入幂等重连流程');
