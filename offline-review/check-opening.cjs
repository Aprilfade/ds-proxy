'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize, OPENING_MINUTES } = require('./stats.js');
const makeReviewSample = require('./sample.js');
const minute = 60000;
const span = (id, duration = 12 * minute, startMs = 0) => ({ id, startMs, endMs: startMs + duration });
const row = (eventId, atMs, sessionId = 1, kind = 'chat') => ({ sessionId, eventId, atMs, kind });
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('全场与开场次序反转，先截断会使跨界冲突多计一次', () => {
  const { spans, events } = makeReviewSample();
  const { sessions } = summarize(spans, events);
  assert.deepEqual(sessions.map(s => s.stats.count), [96, 131, 0]);
  const cut = spans.map(s => span(s.id, 5 * minute, s.startMs));
  assert.equal(summarize(cut, events).sessions[0].stats.count, 31);
  assert.ok(sessions.every(s => s.openings), '缺少整场校正后的等长开场汇总');
  assert.deepEqual(sessions.map(s => s.openings[5].count), [30, 8, 0]);
  assert.deepEqual(sessions.map(s => s.openings[5].raw), [49, 8, 0]);
  assert.equal(sessions[2].openings[10], null);
  assert.deepEqual(OPENING_MINUTES, [1, 5, 10]);
  assert.ok(Object.isFrozen(OPENING_MINUTES));
});

test('错位开场，完整观察差一毫秒不补零，终点事件留给后续分钟', () => {
  const start = Date.UTC(2026, 5, 12, 15, 59, 33, 789);
  for (const n of OPENING_MINUTES) {
    const end = start + n * minute;
    for (const delta of [-1, 0, 1]) {
      const rows = [start - 1, start, end - 1, end].map((t, i) => row(i + 1, t));
      const s = summarize([span(1, n * minute + delta, start)], rows).sessions[0];
      const opening = s.openings[n];
      if (delta === -1) {
        assert.equal(opening, null);
        continue;
      }
      assert.equal(opening.durationMs, n * minute);
      assert.equal(opening.raw, 2);
      assert.equal(opening.count, 2);
      assert.equal(s.stats.count, delta === 1 ? 3 : 2);
      assert.ok(opening.windowPeak.endMs <= end);
    }
  }
});

test('短场与空场分开，档内无互动时不借用档外峰值', () => {
  const [short, empty, late] = summarize([span(1, 59999), span(2), span(3)], [row(1, 0), row(1, 600000, 3)]).sessions;
  for (const n of OPENING_MINUTES) {
    assert.equal(short.openings[n], null);
    assert.deepEqual(empty.openings[n], { durationMs: n * minute, raw: 0, count: 0, windowPeak: null });
    assert.deepEqual(late.openings[n], empty.openings[n]);
  }
  assert.equal(late.windowPeak.count, 1);
});

test('每档单独取完整连续峰，跨分钟、同毫秒、并列最早与更高的全场峰', () => {
  const times = [0, 59000, 61000, 61000, 180000, 180000, 180000, 299999, 300000, 300000, 300000,
    600000, 600000, 600000, 600000, 600000];
  const s = summarize([span(1)], times.map((t, i) => row(i + 1, t))).sessions[0];
  assert.deepEqual(s.openings[1].windowPeak, { count: 2, startMs: 0, endMs: 60000 });
  assert.deepEqual(s.openings[5].windowPeak, { count: 3, startMs: 1001, endMs: 61001 });
  assert.deepEqual(s.openings[10].windowPeak, { count: 4, startMs: 240001, endMs: 300001 });
  assert.equal(s.windowPeak.count, 5);
  assert.deepEqual(s.windowPeak.parts, [{ index: 10, count: 5 }]);
});

test('跨界冲突整组排除，乱序重放、越界、无效行与重叠场次各自归属', () => {
  const spans = [span(1), span(2)];
  const rows = [row(1, 0), row(1, 0), row(1, 0, 2), row(1, 300000), row(2, 0), row(2, 0),
    row(2, 720000), row(2, 0, 1, 'other'), row(3, 0), row(3, 0, 1, 'gift'), row(4, 0, 3)];
  const result = summarize(spans, rows);
  assert.deepEqual(summarize(spans.slice().reverse(), rows.slice().reverse()), result);
  for (const [n, raw] of [[1, 6], [5, 6], [10, 7]]) {
    const a = result.sessions[0].openings[n];
    assert.equal(a.raw, raw);
    assert.equal(a.count, 1);
    assert.equal(a.windowPeak.count, 1);
    const b = result.sessions[1].openings[n];
    assert.equal(b.count, 1);
    assert.equal(b.raw, 1);
  }
});

// 参考实现先逐行核对整场内同号记录，再逐毫秒计数，不使用生产分组或滑动窗口。
function reference(sp, rows, n) {
  const end = sp.startMs + n * minute;
  if (end > sp.endMs) return null;
  const inside = rows.filter(r => r.sessionId === sp.id && r.atMs >= sp.startMs && r.atMs < sp.endMs);
  const raw = inside.filter(r => r.atMs < end);
  const kept = raw.filter((r, i) => raw.findIndex(x => x.eventId === r.eventId) === i
    && inside.every(x => x.eventId !== r.eventId || (x.atMs === r.atMs && x.kind === r.kind)));
  let windowPeak = null;
  for (let t = sp.startMs; t <= end - minute; t++) {
    let count = 0;
    for (const r of kept) if (r.atMs >= t && r.atMs < t + minute) count++;
    if (count && (!windowPeak || count > windowPeak.count)) {
      windowPeak = { startMs: t, endMs: t + minute, count };
    }
  }
  return { durationMs: n * minute, raw: raw.length, count: kept.length, windowPeak };
}

test('固定种子混合样本，独立逐行校正与逐毫秒穷举三档窗口', () => {
  let seed = 19;
  function next(limit) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * limit);
  }
  const start = Date.UTC(2026, 5, 13, 15, 58);
  for (let i = 0; i < 12; i++) {
    const sp = span(1, [300000, 599999, 600000, 690123][i % 4], start + next(minute));
    const rows = [];
    for (let j = 0; j < 22; j++) {
      const r = row(1 + next(30), sp.startMs + next(720000), 1, ['chat', 'sc', 'gift'][next(3)]);
      rows.push(r);
      if (!next(3)) rows.push({ ...r });
    }
    const s = summarize([sp], rows).sessions[0];
    for (const n of OPENING_MINUTES) {
      const opening = s.openings[n];
      assert.deepEqual(opening, reference(sp, rows, n));
      if (!opening) continue;
      const trend = s.minutes.slice(0, n).map(b => b.count);
      assert.equal(opening.count, trend.reduce((sum, x) => sum + x, 0));
      assert.ok((opening.windowPeak?.count || 0) >= Math.max(...trend));
      assert.ok((opening.windowPeak?.count || 0) <= (s.windowPeak?.count || 0));
    }
  }
});

test('冻结输入可重复计算，输出仅含汇总字段，早期档与全场窗口相互独立', () => {
  const spans = Object.freeze([Object.freeze(span(1))]);
  const rows = Object.freeze([Object.freeze(row(931007, 5)), Object.freeze({ ...row(2, 1), extra: '附加样本文本' })]);
  const s = summarize(spans, rows).sessions[0];
  assert.deepEqual(s, summarize(spans, rows).sessions[0]);
  assert.ok(!/atMs|eventId|931007|附加样本文本|groups/.test(JSON.stringify(s.openings)));
  for (const opening of Object.values(s.openings)) {
    assert.deepEqual(Object.keys(opening).sort(), ['count', 'durationMs', 'raw', 'windowPeak']);
    assert.deepEqual(Object.keys(opening.windowPeak).sort(), ['count', 'endMs', 'startMs']);
    assert.equal(opening.raw, 1);
    assert.notEqual(opening.windowPeak, s.windowPeak);
  }
  assert.notEqual(s.openings[1].windowPeak, s.openings[5].windowPeak);
});

test('32 场与 50,000 行集中开场，10,080 段只生成 96 个档位汇总', () => {
  const spans = Array.from({ length: 32 }, (_, i) => span(i + 1, 315 * minute));
  const rows = Array.from({ length: 50000 }, (_, i) => row(i + 1, (i * 7919) % 600000, i % 32 + 1));
  const start = performance.now();
  const { sessions, totals } = summarize(spans, rows);
  const elapsed = performance.now() - start;
  assert.equal(totals.count, 50000);
  assert.equal(sessions.flatMap(s => s.minutes).length, 10080);
  assert.equal(sessions.flatMap(s => Object.values(s.openings)).length, 96);
  assert.equal(sessions.reduce((sum, s) => sum + s.openings[10].count, 0), 50000);
  for (const s of sessions) {
    const { parts, ...peak } = s.windowPeak;
    assert.deepEqual(s.openings[10].windowPeak, peak);
    assert.ok(s.openings[1].count <= s.openings[5].count && s.openings[5].count <= s.openings[10].count);
  }
  console.log('32 场 / 50,000 行 / 10,080 段，含全部开场与全场聚合 ' + elapsed.toFixed(1) + ' ms');
});
