'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const switchStart = source.indexOf('async function switchRoom(newRoomId, commitSettings)');
const switchEnd = source.indexOf('\nfunction recordRoomHistory', switchStart);
assert.ok(switchStart >= 0 && switchEnd > switchStart, '必须找到 switchRoom 函数');
const switchRoom = source.slice(switchStart, switchEnd);
assert.ok(switchRoom.includes('await connectDanmuWs()'), '切房间后仍应启动连接');
assert.ok(!switchRoom.includes("wsState.loginMode = LISTEN_AS === 'admin' ? 'login' : 'anon'"), '切房间完成连接准备后不得抢先把房管状态标记为已认证');

const connectStart = source.indexOf('async function connectDanmuWs()');
const connectEnd = source.indexOf('\nasync function startDanmuWatch()', connectStart);
assert.ok(connectStart >= 0 && connectEnd > connectStart, '必须找到 WebSocket 连接函数');
const connect = source.slice(connectStart, connectEnd);
assert.ok(connect.includes('wsState.loginMode = useLogin ? \'login\' : \'anon\''), '实际登录模式只能在服务端认证成功回调中更新');
const authSuccess = connect.indexOf('if (code === 0) {');
const modeUpdate = connect.indexOf("wsState.loginMode = useLogin ? 'login' : 'anon'", authSuccess);
assert.ok(authSuccess >= 0 && modeUpdate > authSuccess, 'loginMode 更新必须位于 code=0 成功分支');

console.log('✓ 房间切换后不再提前显示房管认证成功');
console.log('✓ loginMode 仅由当前 socket 的服务端认证成功响应更新');
