'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const helperStart = source.indexOf('function getSessionStatsForEvent()');
const helperEnd = source.indexOf('\n}', helperStart) + 2;
const tickStart = source.indexOf('function sessionTick(e)');
const tickEnd = source.indexOf('\n}', tickStart) + 2;
assert.ok(helperStart >= 0 && helperEnd > helperStart, '必须定义场次活动状态门控');
assert.ok(tickStart >= 0 && tickEnd > tickStart, '必须定位场次事件统计函数');

const context = {
  taskGeneration: () => 0, adminQueueGeneration: 0,
  wsState: { liveStatus: 0 },
  sessionStats: null,
  newSessionStats: () => ({
    startAt: Date.now(), roomId: '12345', danmu: 0, sc: 0, scSum: 0,
    gift: 0, giftSum: 0, guard: 0, guardSum: 0,
    userCounts: new Map(), hours: new Array(24).fill(0), words: new Map(),
    violations: 0, warns: 0, bans: 0
  }),
  scheduleSessionCheckpoint: () => { context.scheduled = (context.scheduled || 0) + 1; },
  recordViolationStats: stats => { stats.violations++; },
  Date, String, Number
};
vm.createContext(context);
context.getSessionStatsForEvent = new vm.Script('(' + source.slice(helperStart, helperEnd) + ')').runInContext(context);
const tick = new vm.Script('(' + source.slice(tickStart, tickEnd) + ')').runInContext(context);

// 下播后弹幕监听仍在，但事件不能重新创建场次。
tick({ type: 'danmu', uname: 'offline', text: '离线弹幕', t: Date.now() });
assert.equal(context.sessionStats, null, '明确离线时不得创建场次统计');
assert.equal(context.scheduled || 0, 0, '离线事件不得调度场次检查点');
assert.equal(context.getSessionStatsForEvent(), null, '离线违规路径也不得创建场次统计');

// 开播后首个事件创建新场次，startAt 必须是新场事件时间附近。
const beforeLiveEvent = Date.now();
context.wsState.liveStatus = 1;
tick({ type: 'danmu', uname: 'viewer', text: '新场弹幕', t: Date.now() });
assert.ok(context.sessionStats, '开播后的首个有效事件应创建场次');
assert.ok(context.sessionStats.startAt >= beforeLiveEvent - 50,
  '新场 startAt 不得沿用下播时间或离线期间时间');
assert.equal(context.sessionStats.danmu, 1);
assert.equal(context.sessionStats.userCounts.get('viewer'), 1);
assert.equal(context.scheduled, 1, '有效场次事件应调度检查点');

// 收尾后的空场次引用必须置空，不能把占位对象带进下一场。
const finalizeStart = source.indexOf('function finalizeSessionStats(reason)');
const finalizeEnd = source.indexOf('let reportTempCounter = 0;', finalizeStart);
const finalize = source.slice(finalizeStart, finalizeEnd);
assert.match(finalize, /if \(s\.danmu === 0[\s\S]*?sessionStats = null;/,
  '空场次收尾后必须释放占位统计对象');
assert.match(finalize, /sessionUsage = createEmptySessionUsage\(\);\s*sessionStats = null;\s*syncSessionCheckpoint\(\);[\s\S]*?return report;/,
  '报告成功收尾后必须释放旧场次对象');

const violationStart = source.indexOf('function handleViolation(');
const violationEnd = source.indexOf('\n}', violationStart) + 2;
const violation = source.slice(violationStart, violationEnd);
assert.match(violation, /const ss = getSessionStatsForEvent\(\);\s*if \(ss\) recordViolationStats/,
  '离线违规不得单独创建场次统计');

console.log('✓ 场次边界：下播后离线弹幕/违规不创建或污染统计');
console.log('✓ 场次边界：开播首个有效事件创建独立新场并正确调度检查点');
