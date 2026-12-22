'use strict';

const assert = require('node:assert/strict');
const { createPendingUnbanPersistence } = require('../pending-unban-persistence');

const timers = [];
const cleared = [];
const errors = [];
let closing = false;
let writes = 0;
let failuresRemaining = 2;
let persisted = null;
let latestQueue = ['first'];

const persistence = createPendingUnbanPersistence({
  baseDelayMs: 100,
  maxDelayMs: 400,
  isClosing: () => closing,
  onError: error => errors.push(error.message),
  setTimeout(callback, delay) {
    const timer = { callback, delay, unrefCalled: false, unref() { this.unrefCalled = true; } };
    timers.push(timer);
    return timer;
  },
  clearTimeout(timer) { cleared.push(timer); },
  write() {
    writes++;
    if (failuresRemaining > 0) {
      failuresRemaining--;
      throw new Error('disk unavailable');
    }
    persisted = latestQueue.slice();
  }
});

assert.equal(persistence.save(), false, '首次写盘失败必须如实返回失败');
assert.equal(persistence.pending, true, '写盘失败必须安排后台重试');
assert.equal(timers[0].delay, 100);
assert.equal(timers[0].unrefCalled, true, '重试定时器不得阻止进程退出');
latestQueue = ['first', 'newest'];
timers[0].callback();
assert.equal(persistence.pending, true, '重试仍失败时必须继续重试');
assert.equal(timers[1].delay, 200, '重试间隔应指数退避');
timers[1].callback();
assert.deepEqual(persisted, ['first', 'newest'], '重试必须写入最新队列而非失败时的旧快照');
assert.equal(persistence.pending, false, '写盘成功后必须取消重试');
assert.equal(persistence.attemptCount, 0);
assert.equal(errors.length, 2);

// 退出开始后，后台重试不得重新挂载。
failuresRemaining = 1;
closing = true;
assert.equal(persistence.save(), false);
assert.equal(persistence.pending, false, '退出期间写盘失败不得重新挂载后台定时器');

// 最终 flush 有限次重试，成功返回 true；持续失败返回 false。
closing = false;
failuresRemaining = 1;
assert.equal(persistence.save(), false, '再次模拟写盘失败以建立待取消的后台重试');
assert.equal(persistence.pending, true);
closing = true;
assert.equal(persistence.flush(3), true, '有限次最终写盘应成功');
assert.equal(persistence.pending, false, '最终 flush 必须取消后台重试');
failuresRemaining = 5;
assert.equal(persistence.flush(2), false, '超过限定次数仍失败必须明确返回 false');
assert.equal(writes, 8);
assert.equal(errors.length, 6);
assert.equal(cleared.length, 1, 'flush 必须取消已有后台重试计时器');

console.log('✓ 待解禁队列写盘：失败退避重试、最新状态写入、退出保护与有限最终 flush');
