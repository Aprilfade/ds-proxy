'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('function scheduleReconnect(reason, sourceSocketSeq = null)');
const end = source.indexOf('\nasync function connectDanmuWs()', start);
assert.ok(start >= 0 && end > start, '必须找到 scheduleReconnect 实现');
const fn = source.slice(start, end);
const pendingGuard = fn.indexOf('if (reconnectTimer) return;');
const reconnectStats = fn.indexOf('wsState.reconnects++');
const dropStats = fn.indexOf('noteDrop()');
const authFailureStats = fn.indexOf('loginFailures++');
assert.ok(pendingGuard >= 0, '已有重连计时器时必须直接忽略后续重复失败');
assert.ok(pendingGuard < reconnectStats, '重连去重必须发生在重连次数增加之前');
assert.ok(pendingGuard < dropStats, '重连去重必须发生在掉线窗口统计之前');
assert.ok(pendingGuard < authFailureStats, '重连去重必须发生在房管认证失败次数增加之前');
assert.ok(fn.includes('if (sourceSocketSeq !== null)'), '仍须保留单 socket error/close 去重');

console.log('✓ WebSocket：重连待处理期间的重复失败不会重复污染统计或认证失败计数');
console.log('✓ WebSocket：原有同 socket error/close 去重仍保留');
