'use strict';

const assert = require('node:assert/strict');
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
