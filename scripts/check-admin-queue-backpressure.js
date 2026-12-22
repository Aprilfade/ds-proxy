'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createPendingTaskDedupe } = require('../admin-pending-task-dedupe');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('const adminQueue = [];');
const end = source.indexOf('// 发一条弹幕（房管账号）', start);
assert.ok(start >= 0 && end > start, '找不到管理员发送队列');
const code = source.slice(start, end);

(async () => {
  const logs = [];
  const executed = [];
  const sandbox = {
    Set, Array, Error, createPendingTaskDedupe, createPendingTaskDedupe,
    shutdownRequested: false,
    pushLog: (type, message) => logs.push(message),
    sleep: async () => {},
    ADMIN_SEND_GAP_MS: 0
  };
  const queue = new vm.Script(code + '\nadminBusy = true;\n;({ adminQueue, enqueueAdminTask, runAdminQueue })').runInNewContext(sandbox);

  // 暂时占住队列，确定性验证背压，不依赖真实网络/定时器。
  for (let i = 0; i < 100; i++) {
    assert.equal(queue.enqueueAdminTask('AI回复', async () => {}, false), true);
  }
  assert.equal(queue.adminQueue.length, 100, '互动队列应达到配置上限');
  assert.equal(queue.enqueueAdminTask('SC回答', async () => {}, false), false, '超过上限的普通互动应被拒绝');
  assert.equal(queue.adminQueue.length, 100, '拒绝后队列长度不得增长');
  assert.ok(logs.some(line => line.includes('互动队列已满')), '拒绝时必须留下可诊断日志');

  // 关键场控任务即使互动队列满也必须保留，并按 FIFO 排在互动任务之前。
  assert.equal(queue.enqueueAdminTask('禁言', async () => executed.push('ban-1'), true), true);
  assert.equal(queue.enqueueAdminTask('护主禁言', async () => executed.push('ban-2'), true), true);
  assert.equal(queue.adminQueue.length, 102, '关键场控任务不得因互动队列满而丢弃');
  assert.equal(queue.adminQueue.slice(0, 2).map(x => x.label).join(','), '禁言,护主禁言',
    '关键场控任务应 FIFO 排队');
  assert.equal(queue.adminQueue[0].critical, true);

  // 非关键但显式标记 priority 的任务也必须 FIFO。
  const prioritySandbox = {
    Set, Array, Error, createPendingTaskDedupe, createPendingTaskDedupe,
    shutdownRequested: false,
    pushLog: (type, message) => logs.push(message),
    sleep: async () => {},
    ADMIN_SEND_GAP_MS: 0
  };
  const priorityQueue = new vm.Script(code + '\nadminBusy = true;\n;({ adminQueue, enqueueAdminTask })')
    .runInNewContext(prioritySandbox);
  priorityQueue.enqueueAdminTask('老板提示', async () => {}, true);
  priorityQueue.enqueueAdminTask('老板播报', async () => {}, true);
  priorityQueue.enqueueAdminTask('AI回复', async () => {}, false);
  assert.equal(priorityQueue.adminQueue.map(item => item.label).join(','), '老板提示,老板播报,AI回复',
    '显式优先任务应保持 FIFO，并整体排在普通互动之前');

  // 关键处罚不能被先到达的非关键优先播报挡在后面；三个优先级分别保持 FIFO。
  const tierSandbox = {
    Set, Array, Error, createPendingTaskDedupe,
    shutdownRequested: false,
    pushLog: (type, message) => logs.push(message),
    sleep: async () => {},
    ADMIN_SEND_GAP_MS: 0
  };
  const tierQueue = new vm.Script(code + '\nadminBusy = true;\n;({ adminQueue, enqueueAdminTask })')
    .runInNewContext(tierSandbox);
  tierQueue.enqueueAdminTask('老板提示', async () => {}, true);
  tierQueue.enqueueAdminTask('老板播报', async () => {}, true);
  tierQueue.enqueueAdminTask('AI回复', async () => {}, false);
  tierQueue.enqueueAdminTask('禁言', async () => {}, true);
  tierQueue.enqueueAdminTask('护主禁言', async () => {}, true);
  assert.equal(tierQueue.adminQueue.map(item => item.label).join(','),
    '禁言,护主禁言,老板提示,老板播报,AI回复',
    '关键处罚应优先于普通优先播报，且三个优先级队列各自保持 FIFO');

  // 单独创建空队列，验证任务异常不会卡死后续任务。
  const sandbox2 = {
    Set, Array, Error, createPendingTaskDedupe,
    shutdownRequested: false,
    pushLog: (type, message) => logs.push(message),
    sleep: async () => {},
    ADMIN_SEND_GAP_MS: 0
  };
  const runner = new vm.Script(code + '\n;({ enqueueAdminTask })').runInNewContext(sandbox2);
  runner.enqueueAdminTask('禁言', async () => { throw new Error('simulated failure'); }, true);
  runner.enqueueAdminTask('AI回复', async () => { executed.push('after-failure'); }, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(executed.includes('after-failure'), '任务失败后队列必须继续执行');
  assert.ok(logs.some(line => line.includes('simulated failure')), '任务异常必须记录');

  // 退出时丢弃尚未发送的普通互动，但必须排空已入队的关键场控任务。
  const shutdownSandbox = {
    Set, Array, Error, createPendingTaskDedupe, Date,
    shutdownRequested: false,
    pushLog: (type, message) => logs.push(message),
    sleep: async ms => new Promise(resolve => setTimeout(resolve, ms)),
    ADMIN_SEND_GAP_MS: 0
  };
  const shutdownQueue = new vm.Script(code + '\nadminBusy = true;\n;({ adminQueue, enqueueAdminTask, drainCriticalAdminQueueOnShutdown, release: () => { adminBusy = false; } })')
    .runInNewContext(shutdownSandbox);
  shutdownQueue.enqueueAdminTask('AI回复', async () => executed.push('discarded-ai'), false);
  shutdownQueue.enqueueAdminTask('老板播报', async () => executed.push('discarded-notice'), true);
  shutdownQueue.enqueueAdminTask('禁言', async () => executed.push('shutdown-ban-1'), true);
  shutdownQueue.enqueueAdminTask('护主禁言', async () => executed.push('shutdown-ban-2'), true);
  shutdownSandbox.shutdownRequested = true;
  assert.equal(shutdownQueue.enqueueAdminTask('新禁言', async () => {}, true), false,
    '服务退出后必须拒绝新的队列任务');
  shutdownQueue.release();
  assert.equal(await shutdownQueue.drainCriticalAdminQueueOnShutdown(1000), true,
    '关键场控任务应在退出前排空');
  assert.deepEqual(executed.slice(-2), ['shutdown-ban-1', 'shutdown-ban-2'],
    '关键场控任务应保持 FIFO 并全部执行');
  assert.ok(!executed.includes('discarded-ai') && !executed.includes('discarded-notice'),
    '退出时不应继续发送普通互动或非关键播报');
  assert.ok(logs.some(line => line.includes('关键场控队列已排空')),
    '成功排空关键任务应留下可诊断日志');

  // 超时不能被 shutdown 调用方忽略；源码必须将未排空状态转为非零退出。
  assert.match(source, /const criticalQueueDrained = await drainCriticalAdminQueueOnShutdown\(\);[\s\S]{0,220}if \(!criticalQueueDrained\)[\s\S]{0,180}process\.exitCode = 1;/,
    '关键队列排空超时必须导致非零退出');

  assert.match(source, /adminCurrentTask = \{ label, critical: item\.critical, startedAt \}/,
    '队列必须跟踪当前执行任务');
  assert.match(source, /关键场控任务积压：/,
    '关键任务达到积压阈值时必须产生告警');
  assert.match(source, /未完成任务诊断：/,
    '退出排空超时必须输出任务诊断');
  assert.ok(source.includes('已等待 ${waitMs}ms 才开始执行'),
    '长时间等待任务必须留下耗时诊断');
  assert.ok(source.includes('执行耗时 ${durationMs}ms'),
    '长时间执行任务必须留下耗时诊断');

  console.log('✓ 队列背压：互动容量上限、关键场控保留、关键任务 FIFO 通过');
  console.log('✓ 队列恢复：单个任务失败后后续任务继续执行');
})().catch(error => { console.error(error); process.exitCode = 1; });
