'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
assert.match(source, /let authResponseTimer = null;/, '必须有独立认证响应定时器');
const reconnectStart = source.indexOf('function scheduleReconnect(reason');
const connectStart = source.indexOf('async function connectDanmuWs()', reconnectStart);
const reconnect = source.slice(reconnectStart, connectStart);
assert.ok(reconnect.includes('clearTimeout(authResponseTimer)'), '重连时必须清理认证超时');
const connectEnd = source.indexOf('\nasync function startDanmuWatch()', connectStart);
const connect = source.slice(connectStart, connectEnd);
const send = connect.indexOf('socket.send(makePacket(7,');
const timer = connect.indexOf("authResponseTimer = setTimeout(() =>", send);
assert.ok(send >= 0 && timer > send, '发送认证包后必须启动认证响应超时');
assert.match(connect.slice(timer, timer + 300), /isCurrentSocket\(\) && !authOk/, '超时回调必须验证 socket 序号和认证状态');
assert.match(connect.slice(timer, timer + 400), /15000/, '认证响应超时应为 15 秒');
const response = connect.indexOf('clearTimeout(authResponseTimer);', connect.indexOf('socket.onmessage = ev'));
const success = connect.indexOf('authOk = true;', response);
assert.ok(response >= 0 && success > response, '收到当前 socket 认证响应后必须先清理超时');
const switchStart = source.indexOf('async function switchRoom(newRoomId, commitSettings)');
const switchEnd = source.indexOf('// 房间历史', switchStart);
assert.ok(source.slice(switchStart, switchEnd).includes('clearTimeout(authResponseTimer)'), '切换房间必须清理认证超时');
const shutdown = source.slice(source.indexOf('function shutdown(signal)'));
assert.ok(shutdown.includes('clearTimeout(authResponseTimer)'), '服务退出必须清理认证超时');

console.log('✓ WebSocket：认证响应缺失时 15 秒触发受 socket 序号保护的重连');
console.log('✓ WebSocket：认证响应、重连、切房间和服务退出均清理超时定时器');
