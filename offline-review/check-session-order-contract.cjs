'use strict';

const assert = require('node:assert/strict');
const { inspectSessionOrder } = require('./session-order-contract.js');
const { summarize } = require('./stats.js');
const { auditReviewResult } = require('./integrity-audit.js');
const makeSample = require('./sample.js');

let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

const start = Date.UTC(2026, 11, 31, 15, 59);
const interval = (from, length) => ({ startMs: start + from, endMs: start + from + length });

test('正常、重叠、同刻和跨日场次都按起点非递减通过', () => {
  const result = inspectSessionOrder([
    interval(0, 120000),
    interval(60000, 60000),
    interval(60000, 180000),
    { startMs: Date.UTC(2027, 0, 1, 16, 0), endMs: Date.UTC(2027, 0, 1, 16, 1) }
  ]);
  assert.deepEqual(result, { ok: true, count: 4 });
});

test('交换场次结果顺序会停用审计，避免错误场次序号和峰值归属进入复盘', () => {
  const sample = makeSample();
  const result = summarize(sample.spans, sample.events);
  [result.sessions[0], result.sessions[1]] = [result.sessions[1], result.sessions[0]];
  assert.equal(inspectSessionOrder(result.sessions).ok, false);
  const audit = auditReviewResult(result);
  assert.equal(audit.ok, false);
  assert.doesNotMatch(JSON.stringify(audit), /eventId|sessionId|uid|uname|text/);
});

test('同刻场次无法用起点区分，保持既有按各场独立计时的语义', () => {
  const result = inspectSessionOrder([
    interval(0, 60000), interval(0, 120000), interval(0, 60000)
  ]);
  assert.deepEqual(result, { ok: true, count: 3 });
  const sample = makeSample();
  const summary = summarize(sample.spans, sample.events);
  const before = summary.totals.durationMs;
  assert.equal(auditReviewResult(summary).ok, true);
  assert.equal(summary.totals.durationMs, before);
});

test('缺件、非法时间、逆序和离线上限按整块拒绝', () => {
  for (const sessions of [
    null, [null], [interval(0, 0)], [{ startMs: -1, endMs: 1 }],
    [interval(60000, 60000), interval(0, 60000)],
    Array.from({ length: 33 }, (_, i) => interval(i * 60000, 60000))
  ]) assert.equal(inspectSessionOrder(sessions).ok, false);
  assert.deepEqual(inspectSessionOrder([]), { ok: true, count: 0 });
});

test('只读时间字段，冻结输入不被修改且不读取编号或明细', () => {
  const sessions = Object.freeze([
    Object.freeze({ startMs: start, endMs: start + 60000, id: 7001,
      get events() { throw new Error('禁止读取事件'); },
      get text() { throw new Error('禁止读取原文'); } }),
    Object.freeze({ startMs: start + 60000, endMs: start + 120000, id: 7002 })
  ]);
  const before = sessions.map(({ startMs, endMs }) => [startMs, endMs]);
  assert.deepEqual(inspectSessionOrder(sessions), { ok: true, count: 2 });
  assert.deepEqual(sessions.map(({ startMs, endMs }) => [startMs, endMs]), before);
});

test('不接受非安全整数或超过固定时间上限的时间戳', () => {
  for (const session of [
    { startMs: start + 0.5, endMs: start + 60000 },
    { startMs: NaN, endMs: start + 60000 },
    { startMs: Date.UTC(2100, 0, 1), endMs: Date.UTC(2100, 0, 1) + 1 }
  ]) assert.equal(inspectSessionOrder([session]).ok, false);
});

console.log('总计', passed, '项通过');
