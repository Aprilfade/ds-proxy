'use strict';

const assert = require('node:assert/strict');
const makeReviewSample = require('./sample.js');
const ReviewStats = require('./stats.js');
const { auditReviewResult } = require('./integrity-audit.js');
const buildTrendAxis = require('./trend-axis.js');
const MinuteRange = require('./minute-range.js');

let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

function sampleResult() {
  const sample = makeReviewSample();
  return ReviewStats.summarize(sample.spans, sample.events);
}

function crossDayResult() {
  const minute = 60000;
  const start = Date.UTC(2026, 11, 31, 15, 59, 30, 500);
  const spans = [
    { id: 1, startMs: start, endMs: start + 2 * minute + 1 },
    { id: 2, startMs: Date.UTC(2027, 0, 1, 16, 0), endMs: Date.UTC(2027, 0, 1, 16, 2) }
  ];
  const events = [
    { sessionId: 1, eventId: 1, atMs: start + 59999, kind: 'chat' },
    { sessionId: 1, eventId: 1, atMs: start + 59999, kind: 'chat' },
    { sessionId: 1, eventId: 2, atMs: start + minute, kind: 'gift' },
    { sessionId: 1, eventId: 2, atMs: start + minute + 1, kind: 'gift' },
    { sessionId: 1, eventId: 3, atMs: start + 2 * minute, kind: 'sc' },
    { sessionId: 2, eventId: 1, atMs: Date.UTC(2027, 0, 1, 16, 1), kind: 'chat' }
  ];
  return ReviewStats.summarize(spans, events);
}

test('内置样本通过场次、分钟、峰值和去重守恒审计', () => {
  const result = auditReviewResult(sampleResult());
  assert.equal(result.ok, true);
  assert.deepEqual([result.sessionCount, result.denominator, result.inputRows,
    result.excluded, result.sessionsCrossingDay, result.timezone], [3, 227, 247, 20, 1, 'UTC+08:00']);
  assert.deepEqual(result.rows.map(row => [row.ordinal, row.minutes, row.count,
    row.duplicates, row.conflicts, row.peak && [row.peak.segment, row.peak.count, row.peak.ties]]), [
    [1, 12, 96, 18, 2, [9, 18, 1]],
    [2, 24, 131, 0, 0, [14, 15, 2]],
    [3, 6, 0, 0, 0, null]
  ]);
});

test('跨年场次按毫秒边界计入，校正后峰值和跨日标记可手算', () => {
  const result = auditReviewResult(crossDayResult());
  assert.equal(result.ok, true);
  assert.equal(result.sessionsCrossingDay, 1);
  assert.deepEqual(result.rows.map(row => [row.count, row.duplicates, row.conflicts,
    row.peak && [row.peak.segment, row.peak.count], row.crossesDay]), [
    [2, 1, 2, [1, 1], true], [1, 0, 0, [2, 1], false]
  ]);
});

test('跨日趋势横轴和逐分钟区间共享同一毫秒边界与 UTC+08:00', () => {
  const raw = crossDayResult();
  const session = raw.sessions[0];
  const full = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 23).replace('T', ' ');
  const axis = buildTrendAxis(session, 0, session.minutes, full, 12);
  assert.deepEqual(axis.ticks.map(tick => [tick.time, tick.date]), [
    ['23:59:30.500', '12-31'], ['00:00:30.500', '01-01'], ['00:01:30.500', '']
  ]);
  assert.match(axis.period, /2026-12-31 23:59:30\.500 – 2027-01-01 00:01:30\.501 · UTC\+08:00/);
  const last = MinuteRange.describe(session, 2, session.minutes[2]);
  assert.equal(last.start.dateTime, '2027-01-01T00:01:30.500+08:00');
  assert.equal(last.end.dateTime, '2027-01-01T00:01:30.501+08:00');
});

test('分钟起止不连续时拒绝，不把跨日时间轴错位静默修正', () => {
  const result = sampleResult();
  const broken = structuredClone(result);
  broken.sessions[0].minutes[1].startMs++;
  const audit = auditReviewResult(broken);
  assert.equal(audit.ok, false);
  assert.match(audit.reason, /一致性审计/);
});

test('分钟分母或固定峰值被改写时拒绝部分结果', () => {
  for (const mutate of [
    result => { result.sessions[0].minutes[0].count++; },
    result => { result.sessions[0].stats.count--; },
    result => { result.sessions[0].peak.count++; },
    result => { result.totals.count++; },
    result => { result.totals.perMinute++; },
    result => { result.sessions[1].stats.perMinute++; },
    result => { result.totals.kinds.chat++; }
  ]) {
    const result = structuredClone(sampleResult());
    mutate(result);
    assert.equal(auditReviewResult(result).ok, false);
  }
});

test('重复、冲突、无效和场外行的分母各自对账', () => {
  const result = sampleResult();
  const broken = structuredClone(result);
  broken.totals.raw++;
  assert.equal(auditReviewResult(broken).ok, false);
  const noUnassigned = structuredClone(result);
  noUnassigned.totals.unassigned++;
  assert.equal(auditReviewResult(noUnassigned).ok, false);
  assert.equal(result.totals.rows, result.totals.raw + result.totals.invalid
    + result.totals.outside + result.totals.unassigned);
});

test('连续峰窗口只做形状和贡献守恒核对，非法窗口被拒绝', () => {
  const result = structuredClone(sampleResult());
  result.sessions[0].windowPeak.parts[0].count++;
  assert.equal(auditReviewResult(result).ok, false);
  const short = structuredClone(sampleResult());
  short.sessions[2].windowPeak = { startMs: short.sessions[2].startMs,
    endMs: short.sessions[2].startMs + 59999, count: 1, parts: [{ index: 0, count: 1 }] };
  assert.equal(auditReviewResult(short).ok, false);
});

test('缺字段、超限和错误结构暂停审计，不抛出事件明细', () => {
  for (const value of [null, {}, { sessions: [], totals: null },
    { sessions: new Array(33).fill({}), totals: {} }]) {
    const result = auditReviewResult(value);
    assert.equal(result.ok, false);
    assert.ok(!JSON.stringify(result).match(/eventId|atMs|uid|原文|处罚/));
  }
});

test('审计只读取汇总字段，冻结输入稳定，返回值无场次编号', () => {
  const result = sampleResult();
  const before = JSON.stringify({ totals: result.totals,
    counts: result.sessions.map(session => session.stats.count) });
  result.sessions.forEach(session => Object.defineProperty(session, 'id', {
    configurable: true, get() { throw new Error('禁止读取场次编号'); }
  }));
  Object.defineProperty(result, 'events', {
    configurable: true, get() { throw new Error('禁止读取事件数组'); }
  });
  result.sessions.forEach(session => Object.freeze(session));
  Object.freeze(result.sessions);
  const audit = auditReviewResult(result);
  assert.equal(audit.ok, true);
  assert.equal(JSON.stringify({ totals: result.totals,
    counts: result.sessions.map(session => session.stats.count) }), before);
  assert.doesNotMatch(JSON.stringify(audit.rows), /eventId|sessionId|uid|uname|text/);
  assert.equal(Object.hasOwn(audit.rows[0], 'id'), false);
  assert.equal(Object.hasOwn(audit.rows[0], 'sessionId'), false);
});

console.log('总计', passed, '项通过');
