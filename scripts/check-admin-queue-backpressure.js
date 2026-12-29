'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createPendingTaskDedupe } = require('../admin-pending-task-dedupe');

const { adminQueueStatus, summarizeAdminQueue } = require('../admin-queue-observability');
const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('const adminQueue = [];');
const end = source.indexOf('// 发一条弹幕（房管账号）', start);
assert.ok(start >= 0 && end > start, '找不到管理员发送队列');
const code = source.slice(start, end);

(async () => {
  const logs = [];
  const executed = [];
  const sandbox = {
    Set, Array, Error, AsyncLocalStorage, createPendingTaskDedupe,
    ROOM_ID: '101', shutdownRequested: false,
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
    Set, Array, Error, AsyncLocalStorage, createPendingTaskDedupe,
    ROOM_ID: '101', shutdownRequested: false,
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
    Set, Array, Error, AsyncLocalStorage, createPendingTaskDedupe,
    ROOM_ID: '101', shutdownRequested: false,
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

  // 用实际队列和模拟时钟观察执行、异常、发送间隔与排空，任务全部为本地桩。
  let clock = 1000;
  let rejectTask;
  const gaps = [];
  const sandbox2 = {
    Set, Array, Error, AsyncLocalStorage, createPendingTaskDedupe, adminQueueStatus, Date: { now: () => clock },
    ROOM_ID: '101', shutdownRequested: false,
    pushLog: (type, message) => logs.push(message),
    sleep: async ms => { gaps.push(runner.status()); clock += ms; },
    ADMIN_SEND_GAP_MS: 6000
  };
  const runner = new vm.Script(code + `
    ({ enqueueAdminTask, status: () => adminQueueStatus(adminQueue, adminCurrentTask, Date.now()) })
  `).runInNewContext(sandbox2);
  const idle = runner.status();
  runner.enqueueAdminTask('禁言', () => new Promise((_, reject) => { rejectTask = reject; }), true);
  clock = 1500;
  runner.enqueueAdminTask('AI回复', async () => { executed.push('after-failure'); }, false);
  clock = 2000;
  runner.enqueueAdminTask('发送警告', () => {}, true);
  clock = 32001;
  const pending = { ...idle, pendingCritical: 1, pendingInteraction: 1, oldestCriticalWaitMs: 30001 };
  assert.deepEqual(runner.status(), { ...pending, running: true, currentCritical: true, currentRunMs: 31001 });
  rejectTask(new Error('simulated failure'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(gaps, [pending, { ...idle, pendingInteraction: 1 }], '发送间隔不能沿用已结束任务的耗时');
  assert.deepEqual(runner.status(), idle, '异常后应排空并恢复空闲');
  assert.ok(executed.includes('after-failure'), '任务失败后队列必须继续执行');
  assert.ok(logs.some(line => line.includes('禁言异常')), '任务异常必须记录');

  // 退出时丢弃尚未发送的普通互动，但必须排空已入队的关键场控任务。
  const shutdownSandbox = {
    Set, Array, Error, AsyncLocalStorage, createPendingTaskDedupe, Date, performance,
    ROOM_ID: '101', shutdownRequested: false,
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
  assert.match(source, /const criticalQueueDrained = await drainCriticalAdminQueueOnShutdown\(remaining\(\)\);[\s\S]{0,220}if \(!criticalQueueDrained\)[\s\S]{0,180}process\.exitCode = 1;/,
    '关键队列排空超时必须导致非零退出');

  // 在任务内部重新入队，模拟 20→19→20 和 10→9→10，且不依赖真实时间。
  let now = 1000;
  const messages = [];
  const context = {
    AsyncLocalStorage, createPendingTaskDedupe, ROOM_ID: '101', shutdownRequested: false,
    summarizeAdminQueue: (items, current) => summarizeAdminQueue(items, current, now),
    Date: { now: () => now }, performance: { now: () => now }, ADMIN_SEND_GAP_MS: 0,
    pushLog: (_, line) => messages.push(line),
    sleep: async () => assert.equal(observed.current(), null)
  };
  const observed = new vm.Script(code + `
    adminBusy = true;
    ({ enqueueAdminTask, drainCriticalAdminQueueOnShutdown,
       current: () => adminCurrentTask,
       run: () => { adminBusy = false; return runAdminQueue(); } })
  `).runInNewContext(context);
  const add = (task = () => {}) => observed.enqueueAdminTask('禁言', task);
  const privateText = '模拟正文-UID123456-Cookie-测试密钥';
  observed.enqueueAdminTask('AI回复', () => {});
  now += 500;
  for (let i = 0; i < 20; i++) {
    add(async () => {
      if (i === 0 || i === 11) add();
      if (i === 0) now += 10000;
      if (i === 1) {
        now += 10001;
        throw new Error(privateText);
      }
    });
  }
  assert.ok(messages[0].includes('积压：10 项，最老等待 0ms'));
  now += 30000;
  await observed.run();
  assert.deepEqual(messages.flatMap(line => line.match(/积压：\d+ 项/g) || []),
    ['积压：10 项', '积压：20 项', '积压：20 项', '积压：10 项']);
  assert.equal(observed.current(), null);
  assert.ok(!messages.some(line => /已等待 30000ms|执行耗时 10000ms/.test(line)));
  assert.ok(messages.some(line => line.includes('已等待 40000ms')));
  assert.deepEqual(messages.filter(line => line.includes('执行耗时')),
    ['[队列告警] 任务「禁言」执行耗时 10001ms']);

  let finish;
  add(() => new Promise(resolve => { finish = resolve; }));
  for (let i = 0; i < 21; i++) add();
  observed.enqueueAdminTask('AI回复', () => {});
  now += 1234;
  context.shutdownRequested = true;
  assert.equal(await observed.drainCriticalAdminQueueOnShutdown(0), false);
  const line = messages.find(msg => msg.includes('未完成任务诊断：'));
  const snapshot = JSON.parse(line.split('未完成任务诊断：')[1]);
  assert.deepEqual(snapshot, {
    pendingTotal: 21, pendingCritical: 21, pendingInteraction: 0, oldestWaitMs: 1234,
    currentLabel: '禁言', currentRunMs: 1234,
    pending: Array.from({ length: 20 }, () => ({ label: '禁言', critical: true, waitMs: 1234 }))
  });
  assert.ok(!messages.join('').includes(privateText));
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(observed.current(), null);

  console.log('✓ 队列背压：互动容量上限、关键场控保留、关键任务 FIFO 通过');
  console.log('✓ 队列恢复：单个任务失败后后续任务继续执行');
})().catch(error => { console.error(error); process.exitCode = 1; });
