'use strict';

const assert = require('node:assert/strict');
const { createPendingTaskDedupe } = require('../admin-pending-task-dedupe');

(async () => {
  const dedupe = createPendingTaskDedupe();
  const started = [];
  let wrappedTask;

  assert.equal(dedupe.enqueue('mute:uid-1:60000', wrap => {
    wrappedTask = wrap(async () => started.push('first'));
    return true;
  }), true);
  assert.equal(dedupe.size, 1);
  assert.equal(dedupe.enqueue('mute:uid-1:60000', () => true), false,
    '相同 UID、动作及时长的待执行任务应合并');
  assert.equal(dedupe.enqueue('mute:uid-1:300000', () => true), true,
    '同一 UID 的不同处罚时长不能合并');
  assert.equal(dedupe.enqueue('mute:uid-2:60000', () => true), true,
    '不同 UID 的处罚不能互相合并');
  assert.equal(dedupe.size, 3);

  await wrappedTask();
  assert.deepEqual(started, ['first']);
  assert.equal(dedupe.has('mute:uid-1:60000'), false,
    '任务开始执行前必须释放待执行标记');
  assert.equal(dedupe.enqueue('mute:uid-1:60000', () => true), true,
    '执行中的任务不应阻止新的事件进入队列');

  assert.equal(dedupe.enqueue('mute:uid-3:60000', wrap => {
    wrap(async () => {});
    return false;
  }), false);
  assert.equal(dedupe.has('mute:uid-3:60000'), false,
    '队列拒绝任务时必须释放去重标记');

  assert.throws(() => dedupe.enqueue('mute:uid-4:60000', () => {
    throw new Error('enqueue failure');
  }), /enqueue failure/);
  assert.equal(dedupe.has('mute:uid-4:60000'), false,
    '入队抛错时必须释放去重标记');

  console.log('✓ 管理员待执行处罚去重：同处罚合并、不同 UID/时长隔离、执行前释放、拒绝回滚');
})().catch(error => { console.error(error); process.exitCode = 1; });
