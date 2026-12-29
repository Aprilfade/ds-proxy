'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const { setImmediate } = require('node:timers/promises');
const { bindExit, createBudget, DESKTOP_MS, SERVICE_MS, DRAIN_MS } = require('./exit-host');

test('恢复 Node 可读流以接收 EOF，随后 close 不重复关停', async () => {
  const input = new PassThrough();
  const closed = once(input, 'close');
  const calls = [], errors = [];
  bindExit(input, async signal => calls.push(signal), error => errors.push(error));
  assert.deepEqual(calls, []);
  input.end('control');
  await closed;
  assert.deepEqual(calls, ['SIGTERM']);
  assert.deepEqual(errors, []);
});

test('resume 前监听全部事件，同步 EOF、重入和迟到事件只转交一次', async () => {
  const input = new EventEmitter();
  const calls = [], errors = [];
  let listeners;
  input.resume = () => {
    listeners = input.eventNames().sort();
    input.emit('end');
  };
  bindExit(input, async signal => {
    calls.push(signal);
    if (calls.length === 1) input.emit('close');
  }, error => errors.push(error));
  assert.deepEqual(listeners, ['close', 'end', 'error']);
  assert.deepEqual(calls, ['SIGTERM']);
  await setImmediate();
  input.emit('end');
  input.emit('close');
  input.emit('error', new Error('late'));
  assert.deepEqual(calls, ['SIGTERM']);
  assert.deepEqual(errors, []);
});

test('绑定时已结束、已关闭、已销毁或已出错的流无需再次恢复', () => {
  for (const state of ['readableEnded', 'closed', 'destroyed', 'errored']) {
    const input = new EventEmitter();
    const calls = [], errors = [];
    let resumed = false;
    input[state] = state === 'errored' ? new Error('pipe') : true;
    input.resume = () => { resumed = true; };
    bindExit(input, async signal => calls.push(signal), error => errors.push(error));
    assert.deepEqual(calls, ['SIGTERM'], state);
    assert.equal(resumed, false, state);
    input.emit('close');
    assert.deepEqual(calls, ['SIGTERM'], state);
    assert.deepEqual(errors, input.errored ? [input.errored] : [], state);
  }
});

test('输入 error 和 resume 抛错均报告原异常并触发关停', () => {
  for (const mode of ['error', 'throw']) {
    const input = new EventEmitter();
    const failure = new Error(mode);
    const calls = [], errors = [];
    input.resume = () => {
      if (mode === 'throw') throw failure;
      input.emit('error', failure);
    };
    bindExit(input, async signal => calls.push(signal), error => errors.push(error));
    input.emit('error', failure);
    input.emit('close');
    assert.deepEqual(calls, ['SIGTERM']);
    assert.equal(errors.length, 1);
    assert.equal(errors[0], failure);
  }
});

test('独立 close 触发关停，同步抛错或异步拒绝只报告一次且不重试', async () => {
  for (const mode of ['throw', 'reject']) {
    const input = new EventEmitter();
    input.resume = () => {};
    const failure = new Error(mode);
    const calls = [], errors = [];
    bindExit(input, signal => {
      calls.push(signal);
      if (mode === 'throw') throw failure;
      return Promise.reject(failure);
    }, error => errors.push(error));
    input.emit('close');
    input.emit('end');
    await setImmediate();
    input.emit('close');
    assert.deepEqual(calls, ['SIGTERM']);
    assert.equal(errors.length, 1);
    assert.equal(errors[0], failure);
  }
});

test('诊断回调失败也不会阻止关停或留下未处理的拒绝', async () => {
  const input = new EventEmitter();
  input.resume = () => input.emit('error', new Error('pipe'));
  const calls = [];
  bindExit(input, async signal => calls.push(signal), async () => { throw new Error('log'); });
  await setImmediate();
  assert.deepEqual(calls, ['SIGTERM']);
});

test('队列和解禁从创建时共享 24 秒，单次上限不重设总期限', () => {
  assert.deepEqual([DESKTOP_MS, SERVICE_MS, DRAIN_MS], [30_000, 29_000, 24_000]);
  let time = 123;
  const remaining = createBudget(() => time);
  time += 2_000;
  assert.equal(remaining(120_000), 22_000);
  assert.equal(remaining(500), 500);
  time += 17_000;
  assert.equal(remaining(10_000), 5_000);
  assert.equal(remaining(0), 0);
  assert.equal(remaining(-1), 0);
  assert.equal(remaining(NaN), 0);
  assert.equal(remaining(), 5_000);
});

test('回拨不补时，达到期限或首次查询已超时都永久返回零', () => {
  let time = 0;
  const remaining = createBudget(() => time);
  const delayed = createBudget(() => time);
  time = 23_999;
  assert.equal(remaining(5_000), 1);
  time = -1;
  assert.equal(remaining(30_000), 1);
  time = 24_000;
  assert.equal(remaining(1), 0);
  time++;
  assert.equal(delayed(30_000), 0);
  time = 0;
  assert.equal(remaining(), 0);
  assert.equal(delayed(), 0);
});

test('时钟无效或抛错时不再分配等待时间', () => {
  let time = NaN;
  const invalid = createBudget(() => time);
  time = 0;
  assert.equal(invalid(), 0);
  const remaining = createBudget(() => {
    if (time === 1) throw new Error('clock');
    return time;
  });
  time = 1;
  assert.equal(remaining(), 0);
  time = 2;
  assert.equal(remaining(), 0);
});
