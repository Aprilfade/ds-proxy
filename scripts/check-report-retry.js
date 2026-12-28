'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createReportRetryController } = require('../report-retry');

const scheduled = [];
const cleared = [];
const controller = createReportRetryController({
  baseDelayMs: 100,
  maxDelayMs: 400,
  setTimeout(callback, delay) {
    const timer = { callback, delay, unrefCalled: false, unref() { this.unrefCalled = true; } };
    scheduled.push(timer);
    return timer;
  },
  clearTimeout(timer) { cleared.push(timer); }
});

const target = { roomId: '12345' };
let calls = 0;
assert.equal(controller.schedule(target, (value) => { assert.equal(value, target); calls++; }), 100);
assert.equal(controller.pending, true);
assert.equal(scheduled[0].unrefCalled, true, '重试计时器不得阻止进程退出');
assert.equal(controller.schedule(target, () => {}), false, '同一时刻不得重复排队');
scheduled[0].callback();
assert.equal(calls, 1);
assert.equal(controller.pending, false);
assert.equal(controller.schedule(target, () => {}), 200, '第二次重试应指数退避');
scheduled[1].callback();
assert.equal(controller.schedule(target, () => {}), 400, '退避间隔应封顶');
controller.cancel();
assert.equal(controller.pending, false);
assert.equal(controller.attemptCount, 0);
assert.deepEqual(cleared, [scheduled[2]], '取消时必须清除尚未触发的计时器');
assert.equal(controller.schedule(target, () => {}), 100, '取消后新一轮重试应从基础间隔开始');
console.log('✓ 复盘报告失败重试：去重排队、指数退避、封顶、取消与 unref 均通过');

const proxySource = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const finalizeStart = proxySource.indexOf('function finalizeSessionStats(reason)');
const finalizeEnd = proxySource.indexOf('let reportTempCounter', finalizeStart);
assert.ok(finalizeStart >= 0 && finalizeEnd > finalizeStart, '必须定位场次报告收尾流程');
const finalizeSource = proxySource.slice(finalizeStart, finalizeEnd);
const emptyBranch = finalizeSource.slice(finalizeSource.indexOf('if (s.danmu === 0'), finalizeSource.indexOf('const end = Math.max('));
assert.match(emptyBranch, /reportRetryController\.cancel\(\)/, '空场次收尾必须取消重试');
assert.match(emptyBranch, /sessionUsage = createEmptySessionUsage\(\)/, '空场次收尾必须清空 AI 用量');
assert.match(finalizeSource, /!saveReport\(report\)\)[\s\S]*?catch \(error\) \{[\s\S]*?scheduleFailedReportRetry\(s, reason, end\)/, '报告写入失败必须按原结束时间安排自动重试');
assert.match(finalizeSource, /saveReport\(report\)[\s\S]*?reportRetryController\.cancel\(\)/, '报告成功发布后必须取消重试');
console.log('✓ 复盘报告收尾：失败安排重试，成功/去重/空场次收尾取消重试');
