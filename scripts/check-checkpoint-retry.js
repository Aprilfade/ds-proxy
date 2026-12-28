'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createReportRetryController } = require('../report-retry');

const timers = [];
const controller = createReportRetryController({
  baseDelayMs: 10,
  maxDelayMs: 40,
  setTimeout(callback, delay) {
    const timer = { callback, delay, unrefCalled: false, unref() { this.unrefCalled = true; } };
    timers.push(timer);
    return timer;
  },
  clearTimeout() {}
});
const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('function persistSessionCheckpoint');
const end = source.indexOf('function scheduleFailedReportRetry', start);
assert.ok(start >= 0 && end > start, '必须定位检查点保存和重试实现');
const block = source.slice(start, end);
assert.match(block, /function scheduleFailedCheckpointRetry\(target\)/);
assert.match(block, /sessionStats !== retryTarget/, '重试必须校验原场次身份');
assert.match(block, /checkpointBlockedRooms\.has\(roomId\)/, '损坏/阻断房间不得自动覆盖');
assert.match(block, /if \(!persistSessionCheckpoint\(\)\) scheduleFailedCheckpointRetry\(sessionStats\)/, '写入失败必须继续退避重试');
assert.match(block, /sessionStats === target && !persistSessionCheckpoint\(target\)\) scheduleFailedCheckpointRetry\(target\)/, '首次检查点写入失败必须启动重试');
assert.match(block, /checkpointRetryController\.cancel\(\);\s*return true/, '成功持久化必须取消重试');
assert.equal(controller.schedule({ roomId: '12345' }, () => {}), 10);
assert.equal(timers[0].unrefCalled, true);
assert.equal(controller.schedule({ roomId: '12345' }, () => {}), false);
timers[0].callback();
assert.equal(controller.schedule({ roomId: '12345' }, () => {}), 20, '失败后重试间隔应指数增长');
timers[1].callback();
assert.equal(controller.schedule({ roomId: '12345' }, () => {}), 40, '重试间隔应封顶');
controller.cancel();
assert.equal(controller.pending, false);
assert.equal(controller.attemptCount, 0);
console.log('✓ 场次检查点失败重试：身份隔离、阻断保护、指数退避、封顶与取消');

const finalizeStart = source.indexOf('function finalizeSessionStats(reason)');
const finalizeEnd = source.indexOf('let reportTempCounter', finalizeStart);
const finalize = source.slice(finalizeStart, finalizeEnd);
const emptyBranch = finalize.slice(finalize.indexOf('if (s.danmu === 0'), finalize.indexOf('const end = Math.max('));
assert.match(emptyBranch, /syncSessionCheckpoint\(\)/, '空场次收尾必须同步检查点');
assert.match(block, /function syncSessionCheckpoint\(\)[\s\S]*?checkpointRetryController\.cancel\(\)/, '同步检查点必须取消旧的重试');
const roomSwitch = source.slice(source.indexOf('const old = ROOM_ID'), source.indexOf('// 断开旧连接', source.indexOf('const old = ROOM_ID')));
assert.match(roomSwitch, /checkpointRetryController\.cancel\(\)/, '切换房间必须取消旧场次检查点重试');
console.log('✓ 场次收尾与房间切换会清理旧检查点重试任务');
