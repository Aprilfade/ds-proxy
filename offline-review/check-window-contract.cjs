'use strict';

const assert = require('node:assert/strict');
const makeReviewSample = require('./sample.js');
const ReviewStats = require('./stats.js');
const { inspectWindow, WINDOW_MS } = require('./window-contract.js');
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

test('内置样本的连续峰贡献段落在窗口覆盖分钟内', () => {
  const result = sampleResult();
  for (const session of result.sessions) {
    const checked = inspectWindow(session.windowPeak, session);
    assert.equal(checked.ok, true);
    if (session.windowPeak) assert.ok(checked.covered.length <= 2);
  }
});

test('窗口起点偏移到相邻分钟时拒绝冒用贡献段', () => {
  const result = sampleResult();
  const session = result.sessions[0];
  const forged = structuredClone(session.windowPeak);
  forged.startMs = session.startMs;
  forged.endMs = session.startMs + WINDOW_MS;
  forged.parts = [{ index: 0, count: forged.count }];
  assert.equal(inspectWindow(forged, session).ok, false);
});

test('重复下标、窗口外下标和超过分钟分母均被拒绝', () => {
  const result = sampleResult();
  const session = result.sessions[0];
  const peak = session.windowPeak;
  const variants = [
    { ...peak, parts: [peak.parts[0], peak.parts[0]] },
    { ...peak, parts: [{ index: session.minutes.length, count: peak.count }] },
    { ...peak, parts: peak.parts.map(part => ({ ...part, count: session.minutes[part.index].count + 1 })) }
  ];
  for (const variant of variants) assert.equal(inspectWindow(variant, session).ok, false);
});

test('连续峰不得低于同场固定分段峰值或超出总分母', () => {
  const result = sampleResult();
  const session = result.sessions[0];
  const low = structuredClone(session.windowPeak);
  low.count = session.peak.count - 1;
  low.parts = [{ index: low.parts[0].index, count: low.count }];
  assert.equal(inspectWindow(low, session).ok, false);
  const high = structuredClone(session.windowPeak);
  high.count = session.stats.count + 1;
  high.parts = [{ index: high.parts[0].index, count: high.count }];
  assert.equal(inspectWindow(high, session).ok, false);
});

test('窗口存在但固定分段峰值缺失时停用，不把缺件当作零', () => {
  const result = sampleResult();
  const session = structuredClone(result.sessions[0]);
  session.peak = null;
  assert.equal(inspectWindow(session.windowPeak, session).ok, false);
  session.peak = { count: 0 };
  assert.equal(inspectWindow(session.windowPeak, session).ok, false);
});

test('窗口存在但场次总分母缺失时停用', () => {
  const result = sampleResult();
  const session = structuredClone(result.sessions[0]);
  delete session.stats.count;
  assert.equal(inspectWindow(session.windowPeak, session).ok, false);
});

test('短场允许空窗口，合法窗口仍要求完整 60 秒', () => {
  const spans = [{ id: 1, startMs: 0, endMs: 59999 }];
  const result = ReviewStats.summarize(spans, []);
  const session = result.sessions[0];
  assert.equal(session.windowPeak, null);
  assert.equal(inspectWindow(null, session).ok, true);
  assert.equal(inspectWindow({ startMs: 0, endMs: 59999, count: 1,
    parts: [{ index: 0, count: 1 }] }, session).ok, false);
});

test('一致性审计拒绝窗口贡献篡改并保持匿名输出', () => {
  const result = sampleResult();
  const broken = structuredClone(result);
  const part = broken.sessions[0].windowPeak.parts[0];
  part.index = broken.sessions[0].windowPeak.parts.length > 1
    ? broken.sessions[0].windowPeak.parts[1].index : broken.sessions[0].minutes.length;
  assert.equal(auditReviewResult(broken).ok, false);
  const audit = auditReviewResult(result);
  assert.equal(audit.ok, true);
  assert.doesNotMatch(JSON.stringify(audit), /eventId|sessionId|uid|uname|text/);
});

test('冻结输入可重复核对，模块不读取事件字段', () => {
  const result = sampleResult();
  const session = result.sessions[0];
  Object.defineProperty(session, 'events', { get() { throw new Error('禁止读取事件数组'); } });
  Object.freeze(session.windowPeak.parts);
  Object.freeze(session.windowPeak);
  assert.equal(inspectWindow(session.windowPeak, session).ok, true);
});

console.log('总计', passed, '项通过');
