'use strict';

const assert = require('node:assert/strict');
const makeReviewSample = require('./sample.js');
const ReviewStats = require('./stats.js');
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

test('按场次输出校正分母、平均值、排除量和校正后峰值', () => {
  const result = sampleResult();
  const summary = summarizeSessionRollup(result.sessions, result.totals);
  assert.equal(summary.ok, true);
  assert.equal(summary.denominator, 227);
  assert.equal(summary.inputRows, 247);
  assert.equal(summary.excluded, 20);
  assert.equal(summary.timezone, 'UTC+08:00');
  assert.match(summary.uncertainty, /未量化/);
  assert.match(summary.privacy, /匿名场次汇总/);
  assert.deepEqual(summary.rows.map(row => ({
    ordinal: row.ordinal, count: row.count, raw: row.raw, excluded: row.excluded,
    duplicates: row.duplicates, conflicts: row.conflicts,
    peak: row.peak && [row.peak.segment, row.peak.count, row.peak.ties]
  })), [
    { ordinal: 1, count: 96, raw: 116, excluded: 20, duplicates: 18, conflicts: 2, peak: [9, 18, 1] },
    { ordinal: 2, count: 131, raw: 131, excluded: 0, duplicates: 0, conflicts: 0, peak: [14, 15, 2] },
    { ordinal: 3, count: 0, raw: 0, excluded: 0, duplicates: 0, conflicts: 0, peak: null }
  ]);
});

test('每分钟均值使用本场实长，零互动保持零而不伪造分母', () => {
  const summary = summarizeSessionRollup(...Object.values(sampleResult()));
  assert.equal(summary.rows[0].rate, 96 / 11.5);
  assert.equal(summary.rows[1].rate, 131 / 24);
  assert.equal(summary.rows[2].rate, 0);
  assert.equal(summary.rows[2].correctionShare, null);
});

test('分类缺项、负数、非整数和峰值越界均停止整块发布', () => {
  const result = sampleResult();
  const cases = [
    { totals: { ...result.totals, raw: undefined } },
    { totals: { ...result.totals, count: -1 } },
    { totals: { ...result.totals, duplicates: 1.5 } },
    { sessions: result.sessions.map((s, i) => i ? s : { ...s, stats: { ...s.stats, count: 97 } }) },
    { sessions: result.sessions.map((s, i) => i ? s : { ...s, peak: { ...s.peak, count: 999 } }) },
    { sessions: result.sessions.map((s, i) => i ? s : { ...s, peak: undefined }) }
  ];
  for (const item of cases) {
    const summary = summarizeSessionRollup(item.sessions || result.sessions, item.totals || result.totals);
    assert.equal(summary.ok, false);
  }
});

test('重复和冲突必须精确守恒，不能把排除行混入互动分母', () => {
  const result = sampleResult();
  const broken = result.sessions.map((s, i) => i ? s : {
    ...s, stats: { ...s.stats, duplicates: s.stats.duplicates + 1 }
  });
  const summary = summarizeSessionRollup(broken, result.totals);
  assert.equal(summary.ok, false);
  const totalsBroken = { ...result.totals, count: result.totals.count + 1 };
  assert.equal(summarizeSessionRollup(result.sessions, totalsBroken).ok, false);
});

test('场次时间错误和安全整数溢出不返回部分结果', () => {
  const result = sampleResult();
  const timeBroken = result.sessions.map((s, i) => i ? s : { ...s, endMs: s.endMs + 1 });
  assert.equal(summarizeSessionRollup(timeBroken, result.totals).ok, false);
  const huge = {
    startMs: 0, endMs: Number.MAX_SAFE_INTEGER,
    stats: { durationMs: Number.MAX_SAFE_INTEGER, raw: 1, count: 1, duplicates: 0, conflicts: 0 },
    peak: { index: 0, count: 1, ties: 1 }
  };
  assert.equal(summarizeSessionRollup([huge, huge], { raw: 2, count: 2, duplicates: 0, conflicts: 0 }).ok, false);
});

test('超过 32 场或峰值下标超出场次分钟范围时拒绝输入', () => {
  const result = sampleResult();
  const many = Array.from({ length: 33 }, () => result.sessions[0]);
  assert.equal(summarizeSessionRollup(many, {
    raw: result.totals.raw * 33, count: result.totals.count * 33,
    duplicates: result.totals.duplicates * 33, conflicts: result.totals.conflicts * 33
  }).ok, false);
  const broken = result.sessions.map((s, i) => i ? s : {
    ...s, peak: { ...s.peak, index: Math.ceil(s.stats.durationMs / 60000) }
  });
  assert.equal(summarizeSessionRollup(broken, result.totals).ok, false);
});

test('输入对象冻结后仍可复算，返回值不携带事件或身份字段', () => {
  const result = sampleResult();
  const before = JSON.stringify(result);
  Object.freeze(result.sessions);
  result.sessions.forEach(s => Object.freeze(s));
  const summary = summarizeSessionRollup(result.sessions, result.totals);
  assert.equal(summary.ok, true);
  assert.equal(JSON.stringify(result), before);
  assert.deepEqual(Object.keys(summary.rows[0]).sort(), [
    'conflicts', 'correctionShare', 'count', 'duplicates', 'durationMs',
    'excluded', 'ordinal', 'peak', 'rate', 'raw'
  ].sort());
  assert.doesNotMatch(JSON.stringify(summary.rows), /eventId|uid|uname|text|cookie|password/);
});

console.log('总计', passed, '项通过');
