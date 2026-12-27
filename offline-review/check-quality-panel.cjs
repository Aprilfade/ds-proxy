'use strict';

const assert = require('node:assert/strict');
const { summarizeQuality } = require('./quality-panel.js');

let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

const sessions = [
  { startMs: 0, endMs: 60000, stats: { count: 3 } },
  { startMs: 60000, endMs: 120000, stats: { count: 0 } }
];
const totals = {
  rows: 7, count: 3, duplicates: 1, conflicts: 1, outside: 1, invalid: 1, unassigned: 0
};

test('按场次合计给出校正后互动分母、观察范围与排除占比', () => {
  const result = summarizeQuality(sessions, totals);
  assert.equal(result.ok, true);
  assert.deepEqual([
    result.denominator, result.inputRows, result.excluded, result.durationMs,
    result.duplicates, result.conflicts, result.sessionCount,
    result.sessionsWithInteraction, result.shortSessions
  ], [3, 7, 4, 120000, 1, 1, 2, 1, 0]);
  assert.equal(result.exclusionShare, 4 / 7);
  assert.equal(result.timezone, 'UTC+08:00');
});

test('零行样本保留零分母，不虚构排除率或互动次数', () => {
  const result = summarizeQuality([], {
    rows: 0, count: 0, duplicates: 0, conflicts: 0, outside: 0, invalid: 0, unassigned: 0
  });
  assert.equal(result.ok, true);
  assert.equal(result.denominator, 0);
  assert.equal(result.exclusionShare, null);
  assert.equal(result.durationMs, 0);
  const short = summarizeQuality([{ startMs: 0, endMs: 59999, stats: { count: 0 } }], {
    rows: 0, count: 0, duplicates: 0, conflicts: 0, outside: 0, invalid: 0, unassigned: 0
  });
  assert.equal(short.shortSessions, 1);
});

test('缺字段、负数、非整数和不守恒均停用质量卡片', () => {
  const invalid = [
    { ...totals, invalid: -1 },
    { ...totals, count: 1.5 },
    { ...totals, unassigned: undefined },
    { ...totals, rows: 8 }
  ];
  for (const input of invalid) {
    const result = summarizeQuality(sessions, input);
    assert.equal(result.ok, false);
    assert.ok(result.reason);
  }
  assert.equal(summarizeQuality(sessions, { ...totals, count: 4 }).ok, false);
  assert.equal(summarizeQuality(null, totals).ok, false);
});

test('场次时间、计入次数或总时长越界时不发布部分结果', () => {
  for (const changed of [
    [{ startMs: 100, endMs: 100, stats: { count: 0 } }],
    [{ startMs: 0, endMs: 60000, stats: { count: -1 } }],
    [{ startMs: 0, endMs: 60000, stats: null }]
  ]) {
    const result = summarizeQuality(changed, totals);
    assert.equal(result.ok, false);
    assert.equal(result.denominator, undefined);
  }
});

test('只输出匿名质量摘要，不携带事件、身份或原文附加字段', () => {
  const result = summarizeQuality(sessions, {
    ...totals, uid: '匿名编号', eventId: '合成事件', text: '合成原文'
  });
  assert.equal(result.ok, true);
  assert.doesNotMatch(JSON.stringify(result), /匿名编号|合成事件|合成原文/);
  for (const field of ['uid', 'eventId', 'text']) assert.equal(Object.hasOwn(result, field), false);
  assert.match(result.privacy, /uid|原文|eventId/);
});

test('质量摘要不修改场次或合计输入', () => {
  const inputSessions = JSON.parse(JSON.stringify(sessions));
  const inputTotals = { ...totals };
  summarizeQuality(inputSessions, inputTotals);
  assert.deepEqual(inputSessions, sessions);
  assert.deepEqual(inputTotals, totals);
});
