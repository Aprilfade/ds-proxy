'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize, OPENING_MINUTES, LIMITS } = require('./stats.js');
const makeReviewSample = require('./sample.js');
const buildFixedOpenings = require('./fixed-opening.js');
const minute = 60000;
const span = (id, duration, startMs = 0) => ({ id, startMs, endMs: startMs + duration });
const row = (sessionId, eventId, atMs, kind = 'chat') => ({ sessionId, eventId, atMs, kind });
const fixed = sessions => buildFixedOpenings(sessions, OPENING_MINUTES);
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('短场退出可导致两个方向的反转或虚假增长，固定同组保留原方向', () => {
  for (const [first, last, short] of [[4, 3, 0], [2, 3, 11], [4, 4, 0]]) {
    const spans = [10, 10, 5].map((n, i) => span(i + 1, n * minute));
    const events = [];
    for (const s of spans) {
      for (let t = 0; t < s.endMs; t += minute) {
        const n = s.id === 3 ? short : t < 5 * minute ? first : last;
        for (let i = 0; i < n; i++) events.push(row(s.id, events.length + 1, t + i));
      }
    }
    const { sessions } = summarize(spans, events);
    const before = sessions.reduce((sum, s) => sum + s.openings[5].count, 0) / 15;
    const after = sessions.slice(0, 2).reduce((sum, s) => sum + s.openings[10].count, 0) / 20;
    assert.notEqual(Math.sign(after - before), Math.sign(last - first));
    const group = fixed(sessions);
    assert.equal(group.minutes, 10);
    assert.equal(group.size, 2);
    assert.equal(group.max, Math.max(first, last));
    for (const n of OPENING_MINUTES) {
      const count = n === 10 ? 10 * (first + last) : 2 * n * first;
      assert.deepEqual(group.totals[n], { raw: count, count, durationMs: 2 * n * minute });
    }
  }
});

test('内置三档按同两场汇总，跨档冲突与重放沿用整场校正', () => {
  const { spans, events } = makeReviewSample();
  const { sessions } = summarize(spans, events);
  assert.deepEqual(fixed(sessions), {
    minutes: 10, size: 2, max: 18,
    totals: {
      1: { raw: 5, count: 5, durationMs: 2 * minute },
      5: { raw: 57, count: 38, durationMs: 10 * minute },
      10: { raw: 137, count: 117, durationMs: 20 * minute }
    }
  });
  assert.equal(sessions[2].openings[5].count, 0);
  assert.equal(sessions[0].openings[5].windowPeak.count, 10);
  assert.equal(sessions[0].windowPeak.count, 30);
});

test('错位开场相差一毫秒，刚满十分钟的空场计入，尾端事件不进档', () => {
  const start = Date.UTC(2026, 11, 31, 15, 59, 59, 997);
  const end = start + 10 * minute;
  const spans = [-1, 0, 1].map((delta, i) => span(i + 1, 10 * minute + delta, start));
  const events = [start, start + minute - 1, start + minute, start + 5 * minute, end - 1, end]
    .map((t, i) => row(3, i + 1, t));
  for (let i = 1; i <= 20; i++) events.push(row(1, i, start));
  events.push(row(2, 1, end));
  const { sessions } = summarize(spans, events);
  assert.equal(sessions[0].minutes.length, 10);
  assert.equal(sessions[2].stats.count, 6);
  assert.deepEqual(fixed(sessions), {
    minutes: 10, size: 2, max: 2,
    totals: {
      1: { raw: 2, count: 2, durationMs: 2 * minute },
      5: { raw: 3, count: 3, durationMs: 10 * minute },
      10: { raw: 5, count: 5, durationMs: 20 * minute }
    }
  });
});

test('第十一分钟才出现矛盾时整组排除，重叠场次同号、无效及场外行互不干扰', () => {
  const spans = [span(2, 10 * minute), span(1, 11 * minute)];
  const events = [
    row(1, 1, 0), row(1, 1, 0), row(1, 1, 10 * minute), row(1, 2, minute, 'sc'),
    row(1, 2, minute, 'gift'), row(2, 1, 0), row(2, 1, 0), row(2, 1, 10 * minute),
    row(2, 1, 1, 'invalid'), row(3, 1, 1)
  ];
  const { sessions, totals } = summarize(spans, events);
  assert.equal(totals.conflicts, 5);
  assert.equal(totals.duplicates, 1);
  assert.equal(totals.invalid + totals.outside + totals.unassigned, 3);
  const group = fixed(sessions);
  assert.equal(group.size, 2);
  for (const n of OPENING_MINUTES) {
    assert.deepEqual(group.totals[n], { raw: n === 1 ? 4 : 6, count: 1, durationMs: 2 * n * minute });
  }
  assert.deepEqual(fixed(summarize(spans, events.reverse()).sessions.reverse()), group);
});

test('无共同场次、完整空场、全冲突三种状态的分母和校正前行数可区分', () => {
  const short = [span(1, 10 * minute - 1)];
  for (const sessions of [[], summarize(short, [row(1, 1, 0)]).sessions]) {
    const group = fixed(sessions);
    assert.equal(group.size, 0);
    assert.equal(group.max, 0);
    for (const n of OPENING_MINUTES) {
      assert.deepEqual(group.totals[n], { raw: 0, count: 0, durationMs: 0 });
    }
  }
  for (const events of [[], [row(1, 1, 0), row(1, 1, 1)]]) {
    const group = fixed(summarize([span(1, 10 * minute)], events).sessions);
    assert.equal(group.size, 1);
    assert.equal(group.max, 0);
    for (const n of OPENING_MINUTES) {
      assert.deepEqual(group.totals[n], { raw: events.length, count: 0, durationMs: n * minute });
    }
  }
});

test('不接受乱序档位、缺项、时间错位、伪零、逐分钟与累计数不符的文件组合', () => {
  const { spans, events } = makeReviewSample();
  const run = () => summarize(spans, events).sessions;
  for (const lengths of [null, [], [0, 5], [1, 5, 5], [1, 10, 5], [1, 5.5, 10]]) {
    assert.equal(buildFixedOpenings(run(), lengths), null);
  }
  for (const change of [
    s => { s[0].stats.durationMs--; },
    s => { delete s[0].openings[5]; },
    s => { s[0].openings[10] = null; },
    s => { s[0].openings[1].count++; },
    s => { s[1].openings[5].raw++; },
    s => { s[2].openings[10] = s[0].openings[10]; },
    s => { s[1].minutes[2].startMs++; },
    s => { s[2].minutes[4].endMs--; },
    s => { s[0].minutes[4].count = -1; },
    s => { s[0].minutes[3].raw = 1; },
    s => { delete s[0].minutes[3]; }
  ]) {
    const sessions = run();
    change(sessions);
    assert.equal(fixed(sessions), null);
  }
});

// 独立参考按原始时间边界逐行比对同场同号，不用产品的分钟表或开场汇总。
function reference(spans, events) {
  const common = spans.filter(s => s.endMs - s.startMs >= 600000);
  const totals = {};
  let max = 0;
  for (const n of [1, 5, 10]) {
    let raw = 0;
    let count = 0;
    for (const s of common) {
      const all = events.filter(e => e.sessionId === s.id && e.atMs >= s.startMs && e.atMs < s.endMs);
      const seen = new Set();
      const buckets = Array(n).fill(0);
      for (const e of all) {
        if (e.atMs >= s.startMs + n * minute) continue;
        raw++;
        if (seen.has(e.eventId)) continue;
        seen.add(e.eventId);
        if (all.some(other => other.eventId === e.eventId
          && (other.kind !== e.kind || other.atMs !== e.atMs))) continue;
        count++;
        const index = Math.floor((e.atMs - s.startMs) / minute);
        max = Math.max(max, ++buckets[index]);
      }
    }
    totals[n] = { raw, count, durationMs: n * common.length * minute };
  }
  return { minutes: 10, size: common.length, max, totals };
}

test('80 轮固定种子，按原始行独立比对三档、共同刻度及倒序稳定性', () => {
  let state = 5;
  function random(n) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 4294967296 * n);
  }
  const durations = [1, 59999, 60000, 300000, 599999, 600000, 600001, 720000];
  for (let i = 0; i < 80; i++) {
    const spans = [];
    const events = [];
    for (let id = 1; id <= 8; id++) {
      const start = 1000 + random(minute);
      const duration = durations[random(durations.length)];
      spans.push(span(id, duration, start));
      for (let j = 0; j < 24; j++) {
        const offset = [0, duration, duration - 1, 59999, 60000, 299999, 300000, 599999, 600000,
          random(duration)][random(10)];
        const e = row(id, 1 + random(24), start + offset, ['chat', 'sc', 'gift'][random(3)]);
        events.push(e);
        if (random(3) === 0) events.push({ ...e });
      }
    }
    const expected = reference(spans, events);
    assert.deepEqual(fixed(summarize(spans, events).sessions), expected);
    assert.deepEqual(fixed(summarize(spans.reverse(), events.reverse()).sessions), expected);
  }
});

test('冻结输入仍可复算，输出只有汇总数字，未带出场次或事件字段', () => {
  const { spans, events } = makeReviewSample();
  const { sessions } = summarize(spans, events);
  function freeze(value) {
    if (!value || typeof value !== 'object') return;
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  freeze(sessions);
  const result = fixed(sessions);
  assert.deepEqual(Object.keys(result).sort(), ['max', 'minutes', 'size', 'totals']);
  assert.deepEqual(Object.keys(result.totals), ['1', '5', '10']);
  for (const total of Object.values(result.totals)) {
    assert.deepEqual(Object.keys(total).sort(), ['count', 'durationMs', 'raw']);
    assert.ok(Object.values(total).every(Number.isSafeInteger));
  }
  result.totals[1].count = -1;
  assert.equal(fixed(sessions).totals[1].count, 5);
});

test('容量上限只核对开场前十段，后续分钟不拉高跨档刻度', () => {
  const spans = Array.from({ length: LIMITS.sessions }, (_, i) => span(i + 1, 315 * minute));
  const events = Array.from({ length: LIMITS.events }, (_, i) =>
    row(i % 32 + 1, i + 1, i < 320 ? Math.floor(i / 32) * minute : 314 * minute));
  const start = performance.now();
  const { sessions } = summarize(spans, events);
  const split = performance.now();
  const group = fixed(sessions);
  const end = performance.now();
  assert.equal(sessions.reduce((sum, s) => sum + s.minutes.length, 0), LIMITS.minutes);
  assert.equal(group.size, 32);
  assert.equal(group.max, 1);
  for (const n of OPENING_MINUTES) {
    const count = n * 32;
    assert.deepEqual(group.totals[n], { raw: count, count, durationMs: count * minute });
  }
  for (const s of sessions) s.minutes.length = 10;
  assert.deepEqual(fixed(sessions), group);
  console.log('32 场 / 50,000 行 / 10,080 段，原聚合', (split - start).toFixed(1),
    'ms，固定场次汇总', (end - split).toFixed(3), 'ms');
});
