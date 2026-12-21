'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const match = source.match(/function isDuplicateSocketDropEvent\(socketSeq, lastHandledSeq\) \{[\s\S]*?\n\}/);
assert.ok(match, '必须定义同一 WebSocket 掉线事件去重函数');
const isDuplicate = new vm.Script('(' + match[0] + ')').runInNewContext({});

assert.equal(isDuplicate(7, 7), true,
  '同一 socket 的 error 与 close 事件必须识别为重复');
assert.equal(isDuplicate(8, 7), false,
  '新 socket 的掉线必须独立计数');
assert.equal(isDuplicate(1, 7), false,
  '较旧 socket 序号不能误判为当前序号的重复');
assert.equal(isDuplicate(0, 0), false,
  '无效 socket 序号不得被当作有效重复事件');
assert.equal(isDuplicate(Number.NaN, Number.NaN), false,
  '非有限 socket 序号不得被当作有效重复事件');

const reconnect = source.slice(source.indexOf('function scheduleReconnect(reason'),
  source.indexOf('async function connectDanmuWs()'));
assert.match(reconnect, /sourceSocketSeq = null/,
  '重连函数应接受可选 socket 序号');
assert.match(reconnect, /isDuplicateSocketDropEvent\(sourceSocketSeq, lastHandledSocketDropSeq\)/,
  '重复 socket 事件必须在更新掉线计数之前被拦截');
assert.match(reconnect, /wsState\.reconnects\+\+/,
  '唯一掉线事件仍应正常累计重连次数');
assert.match(reconnect, /loginFailures\+\+/,
  '唯一掉线事件仍应正常累计房管认证失败次数');

const socketHandlers = source.slice(source.indexOf('socket.onerror = ev =>'),
  source.indexOf('\n}', source.indexOf('socket.onerror = ev =>')));
assert.match(socketHandlers, /scheduleReconnect\(`ws error: \$\{detail\}`, mySeq\)/,
  'onerror 必须携带当前 socket 序号');
assert.match(socketHandlers, /scheduleReconnect\(`closed \$\{ev\.code \|\| ''\}`, mySeq\)/,
  'onclose 必须携带当前 socket 序号');

console.log('✓ WebSocket：同一 socket 的 error/close 双事件只计一次');
console.log('✓ WebSocket：新连接独立计数，认证降级计数不被重复事件污染');
