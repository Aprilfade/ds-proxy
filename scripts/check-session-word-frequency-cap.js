'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('function newSessionStats()');
const end = source.indexOf('function finalizeSessionStats(reason)', start);
assert.ok(start >= 0 && end > start, '必须找到场次词频统计逻辑');
const code = 'let sessionStats = null, lastSessionStart = 0;\n' + source.slice(start, end) +
  '\n;({ newSessionStats, sessionTick, get sessionStats() { return sessionStats; } })';
const api = new vm.Script(code).runInNewContext({
  Date, Map, Array, Set, ROOM_ID: 123,
  wsState: { roomTitle: 'test-room', anchorUid: 'anchor' }
});

api.sessionTick({ type: 'danmu', uname: 'Alice', text: '你好你好', t: 1000 });
assert.equal(api.sessionStats.words.get('你好'), 2, '未达到上限时应正常累加词频');
assert.equal(api.sessionStats.words.size, 2, '两个不同的二字词应各占一个词条');

const stats = api.sessionStats;
for (let i = 0; i < 4998; i++) stats.words.set('词' + i, 1);
assert.equal(stats.words.size, 5000, '测试场景应达到 5000 词条上限');
api.sessionTick({ type: 'danmu', uname: 'Alice', text: '你好世界你好', t: 2000 });
assert.equal(stats.words.size, 5000, '达到上限后不得新增第 5001 个不同词条');
assert.equal(stats.words.get('你好'), 4, '达到上限后已收录词条仍必须继续精确累加');
assert.equal(stats.words.has('世界'), false, '达到上限后新词条应被忽略');
assert.equal(stats.danmu, 2, '词频容量限制不能影响弹幕总数');

assert.match(source, /if \(s\.words\.has\(w\)\)[\s\S]*?else if \(s\.words\.size < 5000\)/,
  '已有词条必须先于容量判断执行累加');
console.log('✓ 场次词频：未满容量时正常统计，已收录词条在满容量后仍继续计数');
console.log('✓ 场次词频：5000 词条硬上限与弹幕总数独立性通过');
