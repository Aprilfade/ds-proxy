'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('function newSessionStats()');
const end = source.indexOf('function finalizeSessionStats(reason)', start);
assert.ok(start >= 0 && end > start, '必须找到场次统计初始化与累加逻辑');
const code = 'let sessionStats = null, lastSessionStart = 0;\n' +
  source.slice(start, end) +
  '\n;({ newSessionStats, sessionTick, get sessionStats() { return sessionStats; } })';
const sandbox = { Date, Map, Array, Set, ROOM_ID: 123, wsState: { roomTitle: 'test-room', anchorUid: 'anchor' } };
const api = new vm.Script(code).runInNewContext(sandbox);

const stats = api.newSessionStats();
assert.equal(stats.users, undefined, '不应再额外维护重复的 users Set');
assert.ok(stats.userCounts instanceof Map, '逐用户计数 Map 必须保留');

api.sessionTick({ type: 'danmu', uname: 'Alice', text: '你好', t: 1000 });
api.sessionTick({ type: 'danmu', uname: 'Bob', text: '大家好', t: 2000 });
api.sessionTick({ type: 'danmu', uname: 'Alice', text: '再见', t: 3000 });
assert.equal(api.sessionStats.userCounts.size, 2, '重复用户名只应计为一个去重用户');
assert.equal(api.sessionStats.userCounts.get('Alice'), 2, '重复用户的发言次数必须精确累加');
assert.equal(api.sessionStats.userCounts.get('Bob'), 1, '其他用户计数必须保持准确');
assert.equal(api.sessionStats.danmu, 3, '弹幕总数不得受去重逻辑影响');
assert.equal(api.sessionStats.userCounts.size, new Set(['Alice', 'Bob']).size, 'Map 大小应精确代表去重用户数');

for (let i = 0; i < 10000; i++) api.sessionTick({ type: 'danmu', uname: 'viewer-' + i, text: 'x', t: 4000 + i });
assert.equal(api.sessionStats.userCounts.size, 10002, '大量不同用户名仍必须精确计数');
assert.equal(api.sessionStats.userCounts.get('viewer-9999'), 1, '最后一位用户的计数必须保留');

const finalizeStart = source.indexOf('function finalizeSessionStats(reason)');
const reportSlice = source.slice(finalizeStart, source.indexOf('function saveReport(report)', finalizeStart));
assert.match(reportSlice, /users: s\.userCounts\.size/, '复盘用户数必须从唯一用户 Map 精确计算');
assert.match(reportSlice, /s\.userCounts\.size \? Math\.round\(s\.danmu \/ s\.userCounts\.size/, '人均发言数必须使用精确去重用户数');
assert.doesNotMatch(source.slice(start, source.indexOf('function saveReport(report)', start)), /s\.users|users: new Set\(\)/,
  '场次统计不能继续重复保存用户身份 Set');

console.log('✓ 场次统计：唯一用户数与逐用户发言计数保持精确');
console.log('✓ 场次统计：移除冗余 Set 后，重复用户与 10000 个不同用户回归通过');
