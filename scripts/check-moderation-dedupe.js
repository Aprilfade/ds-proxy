'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('const recentDanmu = new Map();');
const end = source.indexOf('function onDanmu', start);
assert.ok(start >= 0 && end > start, '找不到场控去重实现');

let now = 100000;
const sandbox = { Date: { now: () => now }, Map, ROOM_ID: '101' };
const dedupe = new vm.Script(source.slice(start, end) + '\n;({ isDuplicate })').runInNewContext(sandbox);

assert.equal(dedupe.isDuplicate('uid-1', '违规内容'), false, '首次事件应处理');
assert.equal(dedupe.isDuplicate('uid-1', '违规内容'), true, '相同 uid+文本在窗口内应去重');
assert.equal(dedupe.isDuplicate('uid-2', '违规内容'), false, '不同用户不得互相去重');
assert.equal(dedupe.isDuplicate('uid-1', '另一条内容'), false, '不同文本不得去重');
now += 15000;
assert.equal(dedupe.isDuplicate('uid-1', '违规内容'), false, '超过 15 秒后应允许再次处理');

const onDanmuStart = source.indexOf('function onDanmu(json)');
const onDanmuEnd = source.indexOf('\nfunction noteDrop', onDanmuStart);
const onDanmu = source.slice(onDanmuStart, onDanmuEnd);
assert.match(onDanmu, /if \(replyRoute === 'bossBan'\) \{[^}]*handleBossBan\(uname, text, replyTo, uid \|\| uname\)/,
  '老板禁言指令必须携带发令者和回复目标进入去重分支');
const boss = source.slice(source.indexOf('async function handleBossBan('), source.indexOf('const attackCache ='));
const check = boss.indexOf('if (isDuplicate(sender, [text, replyTo], action))');
for (const effect of ['enqueueAdminTask(', 'banUser1Hour(']) {
  assert.ok(check >= 0 && boss.indexOf(effect) > check, '老板指令先去重，再提示或执行禁言');
}
assert.match(onDanmu, /const duplicateModeration = \(hasKeywordModeration \|\| hasAttackModeration\) && isDuplicate\(uid \|\| uname, text\)/, '护主与关键词场控必须共享同一次去重判定');
assert.match(onDanmu, /if \(atk && !duplicateModeration\)/, '重复攻击事件不得再次进入护主审核/处罚');
assert.match(onDanmu, /if \(hasKeywordModeration && !duplicateModeration\)/, '重复关键词事件不得再次进入审核/处罚');
assert.match(onDanmu, /pushFeed\(\{/, '去重不得影响弹幕流展示');
assert.match(onDanmu, /shouldAutoReply\(/, '场控去重不得整体屏蔽普通 AI 聊天路径');

console.log('✓ 场控幂等：相同 uid+文本去重、用户隔离、文本隔离、15 秒过期通过');
console.log('✓ 场控幂等：老板禁言/护主/关键词共用副作用去重；弹幕流与普通 AI 路径保留');
