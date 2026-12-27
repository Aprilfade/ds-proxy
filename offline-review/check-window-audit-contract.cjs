'use strict';

const assert = require('node:assert/strict');
const makeReviewSample = require('./sample.js');
const ReviewStats = require('./stats.js');
const { inspectWindowAudit } = require('./window-audit-contract.js');
const { auditReviewResult } = require('./integrity-audit.js');

let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

function sampleResult() {
  const sample = makeReviewSample();
  return ReviewStats.summarize(sample.spans, sample.events);
}

test('内置样本的窗口分项与固定分钟和连续峰一致', () => {
  const result = sampleResult();
  for (const session of result.sessions) {
    const checked = inspectWindowAudit(session);
    assert.equal(checked.ok, true);
    if (session.windowAudit) assert.deepEqual(checked.covered, session.windowAudit.map(part => part.index));
  }
});

test('修改窗口原始行数、重复数或冲突数会被拒绝', () => {
  for (const mutate of [
    part => { part.raw++; },
    part => { part.duplicates++; },
    part => { part.conflicts++; }
  ]) {
    const result = sampleResult();
    mutate(result.sessions[0].windowAudit[0]);
    assert.equal(inspectWindowAudit(result.sessions[0]).ok, false);
    assert.equal(auditReviewResult(result).ok, false);
  }
});

test('窗口分项下标、缺件和空窗口组合不能静默通过', () => {
  const result = sampleResult();
  const cases = [];
  const moved = structuredClone(result);
  moved.sessions[0].windowAudit[0].index++;
  cases.push(moved);
  const missing = structuredClone(result);
  delete missing.sessions[0].windowAudit;
  cases.push(missing);
  const empty = structuredClone(result);
  empty.sessions[0].windowAudit = [];
  cases.push(empty);
  const wrongPair = structuredClone(result);
  wrongPair.sessions[0].windowPeak = null;
  cases.push(wrongPair);
  for (const value of cases) {
    assert.equal(inspectWindowAudit(value.sessions[0]).ok, false);
    assert.equal(auditReviewResult(value).ok, false);
  }
});

test('窗口外排除行仍保留在场次分钟，窗口分项只统计交集', () => {
  const result = sampleResult();
  const session = result.sessions[0];
  assert.ok(session.minutes[7].conflicts > 0);
  assert.equal(session.windowAudit[0].conflicts, 0);
  assert.equal(inspectWindowAudit(session).ok, true);
});

test('跨日和短尾样本保持窗口分项边界', () => {
  const minute = 60000;
  const start = Date.UTC(2026, 11, 31, 15, 59, 30, 500);
  const spans = [{ id: 1, startMs: start, endMs: start + 2 * minute + 1 }];
  const events = [
    { sessionId: 1, eventId: 1, atMs: start + 59999, kind: 'chat' },
    { sessionId: 1, eventId: 2, atMs: start + minute, kind: 'gift' },
    { sessionId: 1, eventId: 3, atMs: start + 2 * minute, kind: 'sc' }
  ];
  const session = ReviewStats.summarize(spans, events).sessions[0];
  assert.equal(inspectWindowAudit(session).ok, true);
  const short = ReviewStats.summarize([{ id: 1, startMs: 0, endMs: 59999 }], []).sessions[0];
  assert.equal(short.windowAudit, null);
  assert.equal(inspectWindowAudit(short).ok, true);
});

test('峰值贡献与窗口分项不一致时拒绝，不猜测排除原因', () => {
  const result = sampleResult();
  const session = result.sessions[0];
  session.windowAudit[0].raw = session.windowAudit[0].duplicates
    + session.windowAudit[0].conflicts + session.windowPeak.parts[0].count + 1;
  assert.equal(inspectWindowAudit(session).ok, false);
});

test('冻结输入只读取匿名汇总，不读取事件或编号', () => {
  const result = sampleResult();
  const session = result.sessions[0];
  Object.defineProperty(session, 'events', { get() { throw new Error('禁止读取事件数组'); } });
  Object.defineProperty(session, 'id', { get() { throw new Error('禁止读取场次编号'); } });
  Object.freeze(session.windowAudit);
  Object.freeze(session.windowPeak.parts);
  Object.freeze(session.windowPeak);
  assert.equal(inspectWindowAudit(session).ok, true);
  assert.doesNotMatch(JSON.stringify(inspectWindowAudit(session)), /eventId|sessionId|uid|uname|text/);
});

console.log('总计', passed, '项通过');
