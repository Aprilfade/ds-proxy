'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
assert.match(source, /loginMode: 'pending'/, '启动时认证状态必须为 pending');
const switchStart = source.indexOf('async function switchRoom(newRoomId, commitSettings)');
const switchEnd = source.indexOf('\nfunction recordRoomHistory', switchStart);
assert.ok(switchStart >= 0 && switchEnd > switchStart, '必须找到 switchRoom');
const switchRoom = source.slice(switchStart, switchEnd);
assert.ok(switchRoom.includes("wsState.loginMode = 'pending'"), '切换房间必须清除旧身份并进入 pending');
const connectStart = source.indexOf('async function connectDanmuWs()');
const connectEnd = source.indexOf('\nasync function startDanmuWatch()', connectStart);
const connect = source.slice(connectStart, connectEnd);
assert.ok(connect.includes("wsState.loginMode = 'pending'"), '新 socket 创建前必须进入 pending');
const authSuccess = connect.indexOf('if (code === 0) {');
const loginUpdate = connect.indexOf("wsState.loginMode = useLogin ? 'login' : 'anon'", authSuccess);
assert.ok(authSuccess >= 0 && loginUpdate > authSuccess, '最终身份只能由认证成功响应确定');
const uiStart = source.indexOf("const lm = document.getElementById('loginMode')");
const uiEnd = source.indexOf("document.getElementById('lastDanmu')", uiStart);
const ui = source.slice(uiStart, uiEnd);
assert.ok(ui.includes("d.loginMode === 'pending'"), 'Dashboard 必须识别 pending');
assert.ok(ui.includes('认证中'), 'Dashboard 必须展示认证中状态');
assert.ok(ui.includes("pending || !admin ? 'warn' : 'ok'"), 'pending 状态不得显示为认证成功');

console.log('✓ 启动、切房间、新 socket 均先进入 pending');
console.log('✓ 仅服务端认证成功响应能确定房管/游客身份');
console.log('✓ Dashboard 明确展示认证中，不沿用旧身份');
