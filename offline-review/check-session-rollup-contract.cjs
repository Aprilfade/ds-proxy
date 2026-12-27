'use strict';

const assert = require('node:assert/strict');
const makeReviewSample = require('./sample.js');
const ReviewStats = require('./stats.js');
const { inspectSessionRollup } = require('./session-rollup-contract.js');
const { summarizeSessionRollup } = require('./session-rollup.js');

let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

function sampleResult() {
  const sample = makeReviewSample();
  return ReviewStats.summarize(sample.spans, sample.events);
}

test('正常场次、跨日场次和空场的分母与校正后峰值通过契约', () => {
  const result = sampleResult();
  const audit = inspectSessionRollup(result.sessions, result.totals);
  assert.equal(audit.ok, true);
  assert.deepEqual([audit.count, audit.raw, audit.duplicates, audit.conflicts], [227, 247, 18, 2]);
  assert.equal(audit.durationMs, result.totals.durationMs);
  assert.equal(summarizeSessionRollup(result.sessions, result.totals).ok, true);
});

test('峰值下标和峰高即使仍在合法范围也必须与分钟桶重算结果一致', () => {
  const result = sampleResult();
  for (const [index, count] of [[0, 3], [4, 10], [7, 12], [9, 11]]) {
    const broken = structuredClone(result);
    broken.sessions[0].peak = { index, count, ties: 1 };
    assert.equal(inspectSessionRollup(broken.sessions, broken.totals).ok, false);
    assert.equal(summarizeSessionRollup(broken.sessions, broken.totals).ok, false);
  }
});

test('并列峰数量和零互动场次按分钟桶重算，不采信篡改字段', () => {
  const result = sampleResult();
  const wrongTies = structuredClone(result);
  wrongTies.sessions[1].peak.ties = 1;
  assert.equal(inspectSessionRollup(wrongTies.sessions, wrongTies.totals).ok, false);
  const empty = structuredClone(result);
  empty.sessions[2].peak = { index: 0, count: 0, ties: 1 };
  assert.equal(inspectSessionRollup(empty.sessions, empty.totals).ok, false);
});

test('分钟起止、分钟分母和校正分项任一错位都整块停用', () => {
  const result = sampleResult();
  const changes = [
    value => { value.sessions[0].minutes[1].startMs++; },
    value => { value.sessions[0].minutes[0].count++; },
    value => { value.sessions[0].minutes[0].duplicates++; },
    value => { value.sessions[0].stats.raw++; },
    value => { value.sessions[0].stats.durationMs++; }
  ];
  for (const change of changes) {
    const broken = structuredClone(result);
    change(broken);
    assert.equal(inspectSessionRollup(broken.sessions, broken.totals).ok, false);
  }
});

test('全场去重、冲突和互动分母不能从场次合计中漂移', () => {
  const result = sampleResult();
  for (const field of ['count', 'raw', 'duplicates', 'conflicts']) {
    const broken = structuredClone(result);
    broken.totals[field]++;
    assert.equal(inspectSessionRollup(broken.sessions, broken.totals).ok, false);
  }
});

test('同刻场次保持稳定顺序，逆序输入和越界时刻均拒绝', () => {
  const result = sampleResult();
  const reversed = structuredClone(result.sessions).reverse();
  assert.equal(inspectSessionRollup(reversed, result.totals).ok, false);
  const broken = structuredClone(result);
  broken.sessions[0].startMs = Date.UTC(2100, 0, 1) + 1;
  assert.equal(inspectSessionRollup(broken.sessions, broken.totals).ok, false);
});

test('短尾、跨日和完整空场保留真实时长，不补齐分钟', () => {
  const minute = 60000;
  const spans = [
    { id: 1, startMs: Date.UTC(2026, 11, 31, 15, 59, 59, 999), endMs: Date.UTC(2026, 11, 31, 15, 59, 59, 999) + 2 },
    { id: 2, startMs: Date.UTC(2027, 0, 1, 16, 0), endMs: Date.UTC(2027, 0, 1, 16, 2) }
  ];
  const result = ReviewStats.summarize(spans, [
    { sessionId: 1, eventId: 1, atMs: spans[0].startMs, kind: 'chat' },
    { sessionId: 2, eventId: 2, atMs: spans[1].startMs + minute, kind: 'gift' }
  ]);
  assert.equal(inspectSessionRollup(result.sessions, result.totals).ok, true);
  assert.equal(result.sessions[0].minutes.length, 1);
  assert.equal(result.sessions[0].endMs - result.sessions[0].startMs, 2);
});

test('缺字段、非整数、负数和超过场次数量上限不发布部分结果', () => {
  const result = sampleResult();
  const invalid = [
    { sessions: null, totals: result.totals },
    { sessions: result.sessions, totals: { ...result.totals, count: 1.5 } },
    { sessions: result.sessions, totals: { ...result.totals, raw: -1 } },
    { sessions: Array.from({ length: 33 }, () => result.sessions[0]),
      totals: { count: 96 * 33, raw: 116 * 33, duplicates: 18 * 33, conflicts: 2 * 33 } }
  ];
  for (const item of invalid) assert.equal(inspectSessionRollup(item.sessions, item.totals).ok, false);
});

test('冻结输入可重复计算，输出不携带身份、原文或事件字段', () => {
  const result = sampleResult();
  const before = JSON.stringify(result);
  Object.freeze(result.sessions);
  result.sessions.forEach(session => {
    Object.freeze(session.minutes);
    session.minutes.forEach(Object.freeze);
    Object.freeze(session.stats);
    Object.freeze(session);
  });
  const output = inspectSessionRollup(result.sessions, result.totals);
  assert.equal(output.ok, true);
  assert.equal(JSON.stringify(result), before);
  assert.doesNotMatch(JSON.stringify(output), /uid|eventId|sessionId|uname|text|cookie|password/);
});

console.log('总计', passed, '项通过');
