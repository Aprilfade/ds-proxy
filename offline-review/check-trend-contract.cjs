'use strict';

const assert = require('node:assert/strict');
const makeReviewSample = require('./sample.js');
const ReviewStats = require('./stats.js');
const buildTrendAxis = require('./trend-axis.js');
const { inspectTrendPage } = require('./trend-contract.js');

const minute = 60000;
const full = ms => new Date(ms + 8 * 3600000).toISOString()
  .slice(0, ms % 1000 ? 23 : 19).replace('T', ' ');
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

function result(spans, events = []) {
  return ReviewStats.summarize(spans, events);
}

function page(session, offset = 0) {
  const buckets = session.minutes.slice(offset, offset + 12);
  const axis = buildTrendAxis(session, offset, buckets, full, 12);
  return { buckets, axis };
}

test('正常页的去重分项、校正后分母和固定时区时间轴一致', () => {
  const sample = makeReviewSample();
  const output = result(sample.spans, sample.events);
  for (const session of output.sessions) {
    for (let offset = 0; offset < session.minutes.length; offset += 12) {
      const current = page(session, offset);
      const audit = inspectTrendPage(session, offset, current.buckets, current.axis, 12);
      assert.equal(audit.ok, true);
      assert.equal(audit.timezone, 'UTC+08:00');
      assert.equal(audit.denominator,
        current.buckets.reduce((sum, bucket) => sum + bucket.count, 0));
    }
  }
});

test('错误 UTC 格式化器即使产生轴对象也会被拒绝', () => {
  const start = Date.UTC(2026, 11, 31, 15, 59);
  const session = result([{ id: 1, startMs: start, endMs: start + minute }]).sessions[0];
  const buckets = session.minutes;
  const utcAxis = buildTrendAxis(session, 0, buckets,
    ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' '), 12);
  assert.equal(utcAxis.ticks[0].time, '15:59');
  assert.equal(inspectTrendPage(session, 0, buckets, utcAxis, 12).ok, false);
});

test('跨年毫秒边界的日期标记、页范围和不含终点口径通过', () => {
  const start = Date.UTC(2026, 11, 31, 15, 59, 30, 500);
  const session = result([{ id: 1, startMs: start, endMs: start + 2 * minute + 1 }]).sessions[0];
  const current = page(session);
  assert.deepEqual(current.axis.ticks.map(tick => [tick.time, tick.date]), [
    ['23:59:30.500', '12-31'], ['00:00:30.500', '01-01'], ['00:01:30.500', '']
  ]);
  const audit = inspectTrendPage(session, 0, current.buckets, current.axis, 12);
  assert.equal(audit.ok, true);
  assert.match(current.axis.period, /2026-12-31 23:59:30\.500 – 2027-01-01 00:01:30\.501/);
});

test('尾段从 1 毫秒到整分钟按实长核对，满分钟不保留尾段说明', () => {
  for (const duration of [1, 59999, 60000, 60001]) {
    const session = result([{ id: 1, startMs: 0, endMs: duration }]).sessions[0];
    const current = page(session);
    const audit = inspectTrendPage(session, 0, current.buckets, current.axis, 12);
    assert.equal(audit.ok, true);
    if (duration < minute) assert.match(current.axis.tail, /第 1 段仅/);
    else if (duration > minute) assert.match(current.axis.tail, /第 2 段仅/);
    else assert.equal(current.axis.tail, '');
  }
});

test('当前页分母、重复或冲突分项被改写时停用，不推测其他页', () => {
  const sample = makeReviewSample();
  const session = result(sample.spans, sample.events).sessions[0];
  for (const change of [
    value => { value.count++; },
    value => { value.duplicates++; },
    value => { value.conflicts++; },
    value => { value.raw++; }
  ]) {
    const current = page(session);
    const broken = structuredClone(current.buckets);
    change(broken[0]);
    const axis = buildTrendAxis(session, 0, broken, full, 12);
    assert.equal(inspectTrendPage(session, 0, broken, axis, 12).ok, false);
  }
});

test('标签、范围和尾段任一篡改都会停用时间轴', () => {
  const session = result([{ id: 1, startMs: 1234, endMs: 2 * minute + 1234 }]).sessions[0];
  const current = page(session);
  for (const change of [
    axis => { axis.ticks[0].time = '00:00'; },
    axis => { axis.ticks[0].date = '01-01'; },
    axis => { axis.period += ' '; },
    axis => { axis.tail = '伪造'; }
  ]) {
    const broken = structuredClone(current.axis);
    change(broken);
    assert.equal(inspectTrendPage(session, 0, current.buckets, broken, 12).ok, false);
  }
});

test('页偏移、缺段和非法观察范围不生成部分结论', () => {
  const session = result([{ id: 1, startMs: 0, endMs: minute }]).sessions[0];
  const current = page(session);
  for (const [offset, buckets, axis] of [
    [-1, current.buckets, current.axis],
    [1, current.buckets, current.axis],
    [0, [], current.axis],
    [0, current.buckets, null]
  ]) assert.equal(inspectTrendPage(session, offset, buckets, axis, 12).ok, false);
  const broken = { ...session, endMs: session.endMs + 1 };
  assert.equal(inspectTrendPage(broken, 0, current.buckets, current.axis, 12).ok, false);
});

test('分项相加超出安全整数范围时拒绝时间轴', () => {
  const session = result([{ id: 1, startMs: 0, endMs: minute }]).sessions[0];
  const current = page(session);
  const broken = structuredClone(session);
  broken.stats.raw = Number.MAX_SAFE_INTEGER;
  broken.stats.count = Number.MAX_SAFE_INTEGER;
  broken.stats.duplicates = Number.MAX_SAFE_INTEGER;
  broken.stats.conflicts = Number.MAX_SAFE_INTEGER;
  assert.equal(inspectTrendPage(broken, 0, current.buckets, current.axis, 12).ok, false);
});

test('克隆和冻结的匿名输入仍可核对，函数不修改输入', () => {
  const sample = makeReviewSample();
  const session = result(sample.spans, sample.events).sessions[0];
  const current = page(session);
  const frozenSession = structuredClone(session);
  const frozenBuckets = frozenSession.minutes.slice(0, 12);
  const frozenAxis = structuredClone(current.axis);
  Object.freeze(frozenSession.stats);
  Object.freeze(frozenSession.minutes);
  frozenSession.minutes.forEach(Object.freeze);
  Object.freeze(frozenSession);
  frozenBuckets.forEach(Object.freeze);
  Object.freeze(frozenBuckets);
  Object.freeze(frozenAxis.ticks);
  Object.freeze(frozenAxis);
  const before = JSON.stringify({ session: frozenSession, axis: frozenAxis });
  assert.equal(inspectTrendPage(frozenSession, 0, frozenBuckets, frozenAxis, 12).ok, true);
  assert.equal(JSON.stringify({ session: frozenSession, axis: frozenAxis }), before);
});

test('只读取当前页，远端分钟桶不会被趋势契约访问', () => {
  const session = result([{ id: 1, startMs: 0, endMs: 200 * minute }]).sessions[0];
  const current = page(session, 0);
  const distant = session.minutes[150];
  let reads = 0;
  Object.defineProperty(session.minutes, 150, {
    configurable: true,
    get() { reads++; return distant; }
  });
  assert.equal(inspectTrendPage(session, 0, current.buckets, current.axis, 12).ok, true);
  assert.equal(reads, 0);
});

test('输出只含匿名页摘要，不带出事件或身份字段', () => {
  const sample = makeReviewSample();
  const session = result(sample.spans, sample.events).sessions[0];
  const current = page(session);
  const output = inspectTrendPage(session, 0, current.buckets, current.axis, 12);
  assert.doesNotMatch(JSON.stringify(output), /eventId|sessionId|uid|uname|text|cookie|password/);
  assert.deepEqual(Object.keys(output).sort(),
    ['crossesDay', 'denominator', 'inputRows', 'ok', 'tail', 'timezone'].sort());
});

test('固定种子逐页核对跨日标签和页面分母', () => {
  let seed = 17;
  const random = limit => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * limit);
  };
  for (let i = 0; i < 96; i++) {
    const start = Date.UTC(1971 + random(128), random(12), 1 + random(28), 15, 59)
      - random(24) * minute + [0, 1, 59999, random(minute)][i % 4];
    const length = 1 + random(48) * minute + [1, 59999, 60000][random(3)];
    const session = result([{ id: 1, startMs: start, endMs: start + length }]).sessions[0];
    for (let offset = 0; offset < session.minutes.length; offset += 12) {
      const current = page(session, offset);
      assert.equal(inspectTrendPage(session, offset, current.buckets, current.axis, 12).ok, true);
    }
  }
});

console.log('总计', passed, '项通过');
