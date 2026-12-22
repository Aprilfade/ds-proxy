'use strict';

const assert = require('node:assert/strict');
const { summarizeAdminQueue } = require('../admin-queue-observability');

const queue = [
  { label: '禁言', critical: true, enqueuedAt: 1000 },
  { label: 'AI回复', critical: false, enqueuedAt: 2500 },
  { label: '护主禁言', critical: true, enqueuedAt: 3000 }
];
const summary = summarizeAdminQueue(queue, { label: '发送警告', startedAt: 4000 }, 6000);
assert.equal(summary.pendingTotal, 3);
assert.equal(summary.pendingCritical, 2);
assert.equal(summary.pendingInteraction, 1);
assert.equal(summary.oldestWaitMs, 5000);
assert.equal(summary.currentLabel, '发送警告');
assert.equal(summary.currentRunMs, 2000);
assert.deepEqual(summary.pending.map(x => x.label), ['禁言', 'AI回复', '护主禁言']);
assert.equal(summary.pending[0].waitMs, 5000);
assert.equal(summary.pending[0].critical, true);

const empty = summarizeAdminQueue([], null, 9000);
assert.equal(empty.pendingTotal, 0);
assert.equal(empty.oldestWaitMs, 0);
assert.equal(empty.currentLabel, null);
assert.equal(empty.currentRunMs, 0);

const capped = summarizeAdminQueue(Array.from({length: 30}, (_, i) => ({
  label: `task-${i}`, critical: i % 2 === 0, enqueuedAt: 5000
})), null, 5000);
assert.equal(capped.pendingTotal, 30);
assert.equal(capped.pending.length, 20, '诊断清单最多暴露 20 条，避免日志膨胀');

console.log('✓ 管理员队列可观测性：队列分类、最老等待、当前执行耗时、诊断清单上限');
