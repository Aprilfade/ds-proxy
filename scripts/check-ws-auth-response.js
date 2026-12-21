'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const parserStart = source.indexOf('function parsePackets(buf, depth = 0, onAuthResult = null, onHeartbeatPong = null)');
const parserEnd = source.indexOf('\nfunction ', parserStart + 10);
assert.ok(parserStart >= 0 && parserEnd > parserStart, '必须找到带认证回调的协议解析器');
const parser = source.slice(parserStart, parserEnd);
assert.ok(parser.includes('parsePackets(body, depth + 1, onAuthResult, onHeartbeatPong)'), '压缩包递归解析必须传递认证回调');
assert.ok(parser.includes('if (op === 8)'), '必须识别认证响应 op=8');
assert.ok(parser.includes('onAuthResult(r.code)'), '认证响应必须把服务端 code 交给当前 socket');
assert.ok(parser.includes('if (r.code === 0)'), '只有 code=0 才能记录认证成功');

const onmessageStart = source.indexOf('socket.onmessage = ev =>');
const onerrorStart = source.indexOf('socket.onerror = ev =>', onmessageStart);
assert.ok(onmessageStart >= 0 && onerrorStart > onmessageStart, '必须找到 socket 消息处理器');
const onmessage = source.slice(onmessageStart, onerrorStart);
assert.ok(onmessage.includes('parsePackets(Buffer.from(ev.data), 0, code =>'), '当前 socket 必须接收协议解析器的认证结果');
assert.ok(onmessage.includes('if (code === 0) {'), '只有认证成功响应才允许标记 connected');
assert.ok(onmessage.includes('authOk = true'), '认证成功后才允许置 authOk');
assert.ok(onmessage.includes('danmu auth rejected:'), '非零认证结果必须走当前 socket 的失败恢复路径');
assert.ok(!/if \(!wsState\.connected\)\s*\{\s*wsState\.connected = true/.test(onmessage), '普通消息不得再隐式证明认证成功');

console.log('✓ WebSocket：仅 op=8/code=0 确认认证成功');
console.log('✓ WebSocket：认证失败进入当前连接恢复流程，压缩包递归保留回调');
