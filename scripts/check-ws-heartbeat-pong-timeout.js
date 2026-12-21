'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const parserStart = source.indexOf('function parsePackets(buf, depth = 0, onAuthResult = null, onHeartbeatPong = null)');
const parserEnd = source.indexOf('\nfunction ', parserStart + 10);
assert.ok(parserStart >= 0 && parserEnd > parserStart, '必须找到带 Pong 回调的解析器');
const parser = source.slice(parserStart, parserEnd);
assert.ok(parser.includes('if (op === 3)'), '必须识别 B 站心跳响应 op=3');
assert.ok(parser.includes('onHeartbeatPong()'), '收到 Pong 必须触发回调');
assert.ok(parser.includes('parsePackets(body, depth + 1, onAuthResult, onHeartbeatPong)'), '压缩包递归必须保留 Pong 回调');

const start = source.indexOf('socket.onopen = () =>');
const end = source.indexOf('socket.onerror = ev =>', start);
const handlers = source.slice(start, end);
assert.ok(handlers.includes('heartbeatTimeoutTimer = setTimeout('), '发送心跳后必须启动超时计时器');
assert.ok(handlers.includes("scheduleReconnect('heartbeat pong timeout', mySeq)"), 'Pong 超时必须触发当前 socket 重连');
assert.ok(handlers.includes('clearTimeout(heartbeatTimeoutTimer)'), '收到 Pong 时必须清理超时计时器');
assert.ok(handlers.includes('if (mySeq !== socketSeq) return;'), '旧 socket 的 Pong 不得清理新连接超时计时器');
assert.ok(handlers.includes('}, 15000);'), 'Pong 超时阈值应为 15 秒');

const reconnect = source.slice(source.indexOf('function scheduleReconnect(reason'), source.indexOf('async function connectDanmuWs()'));
assert.ok(reconnect.includes('clearTimeout(heartbeatTimeoutTimer)'), '进入重连时必须清理 Pong 超时计时器');
const shutdown = source.slice(source.indexOf('function shutdown(signal)'), source.length);
assert.ok(shutdown.includes('clearTimeout(heartbeatTimeoutTimer)'), '关闭服务时必须清理 Pong 超时计时器');

console.log('✓ WebSocket：op=3 Pong 响应和压缩递归回调');
console.log('✓ WebSocket：15 秒 Pong 超时触发重连，旧连接隔离及退出清理通过');
