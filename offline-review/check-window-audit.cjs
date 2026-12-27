'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize, LIMITS } = require('./stats.js');
const minute = 60000;
const span = (id = 1, length = 120000, startMs = 0) => ({ id, startMs, endMs: startMs + length });
const row = (eventId, atMs, sessionId = 1, kind = 'chat') => ({ sessionId, eventId, atMs, kind });
const single = (events, s = span()) => summarize([s], events).sessions[0];
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('相同的旧汇总和峰值，四种不同的窗内排除量与原因', () => {
  let previous;
  for (const duplicates of [0, 1]) {
    for (const conflicts of [0, 1]) {
      const events = [0, 30000, 31000, 89999, 89999].map((t, i) => row(i + 1, t));
      events.push(duplicates ? row(2, 30000) : row(1, 0), row(6, conflicts ? 30000 : 29999), row(6, 90000));
      const { windowAudit, ...old } = single(events);
      if (previous) assert.deepEqual(old, previous);
      previous = old;
      assert.deepEqual([old.windowPeak.startMs, old.windowPeak.endMs, old.windowPeak.count], [30000, 90000, 4]);
      assert.deepEqual(windowAudit, [
        { index: 0, raw: 2 + duplicates + conflicts, duplicates, conflicts },
        { index: 1, raw: 2, duplicates: 0, conflicts: 0 }
      ]);
      assert.deepEqual(single(events.reverse()).windowAudit, windowAudit);
    }
  }
});

test('内置首场第八段冲突位于窗外，次场跨页与空场互不影响', () => {
  const { spans, events } = require('./sample.js')();
  const { sessions: [a, b, c], totals } = summarize(spans, events);
  assert.equal(a.minutes[7].conflicts, 1);
  assert.deepEqual(a.windowAudit, [
    { index: 7, raw: 12, duplicates: 0, conflicts: 0 },
    { index: 8, raw: 18, duplicates: 0, conflicts: 0 }
  ]);
  assert.deepEqual(b.windowAudit.map(p => [p.index, p.raw]), [[11, 8], [12, 9]]);
  assert.equal(c.windowAudit, null);
  assert.equal(a.openings[5].count, 30);
  assert.equal(totals.count, 227);
});

test('非整分开场，恰好一分钟、少一毫秒、空场、全冲突与最早并列', () => {
  const t = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  const e = row(1, t);
  const events = [e, e, row(2, t + minute - 1), row(1, t + minute)];
  assert.equal(single(events, span(1, minute - 1, t)).windowAudit, null);
  assert.equal(single([], span(1, minute, t)).windowAudit, null);
  assert.equal(single([e, row(1, t + 1)], span(1, minute, t)).windowAudit, null);
  const s = single(events, span(1, minute, t));
  assert.deepEqual(s.windowAudit, [{ index: 0, raw: 3, duplicates: 1, conflicts: 0 }]);
  assert.equal(s.stats.outside, 1);
  const tie = single([row(1, 0), row(2, minute), row(2, minute)]);
  assert.equal(tie.windowPeak.startMs, 0);
  assert.deepEqual(tie.windowAudit, [{ index: 0, raw: 1, duplicates: 0, conflicts: 0 }]);
});

test('仅排除的交叠段也保留，同号冲突横跨两端，尾段只有一毫秒', () => {
  const t = 23456;
  const e = row(2, t + 1);
  const events = [row(1, t + minute), row(1, t + minute), e, e, row(2, t), row(2, t + minute),
    row(3, t + minute, 1, 'sc'), row(3, t + minute, 1, 'gift'), row(1, t + minute + 1)];
  const s = single(events, span(1, minute + 1, t));
  assert.equal(s.windowPeak.startMs, t + 1);
  assert.deepEqual(s.windowPeak.parts, [{ index: 1, count: 1 }]);
  assert.deepEqual(s.windowAudit, [
    { index: 0, raw: 2, duplicates: 0, conflicts: 2 },
    { index: 1, raw: 5, duplicates: 1, conflicts: 3 }
  ]);
  assert.equal(s.stats.conflicts, 6);
  assert.equal(s.stats.outside, 1);
});

test('跨场同号、时间越界、无效行和无归属行不能污染二次核对', () => {
  const e = row(1, 89999);
  const rows = [e, e, row(1, 120000), { ...e, extra: '合成附注' }, row(0, 89999),
    row(1, 89999.5), row(1, 89999, 1, 'other'), null, {}, row(1, 89999, 3),
    row(1, 89999, 2), row(1, 90000, 2), row(2, 89999, 2)];
  const { sessions: [a, b], totals } = summarize([span(2), span(1)], rows);
  assert.deepEqual([totals.invalid, totals.outside, totals.unassigned], [4, 1, 3]);
  assert.deepEqual(a.windowAudit[1], { index: 1, raw: 2, duplicates: 1, conflicts: 0 });
  assert.deepEqual(b.windowAudit[1], { index: 1, raw: 2, duplicates: 0, conflicts: 1 });
  assert.deepEqual(a.windowAudit[0], { index: 0, raw: 0, duplicates: 0, conflicts: 0 });
});

test('冻结输入可复算，窗内只输出段下标和计数', () => {
  const e = Object.freeze(row(981234, 89999));
  const events = Object.freeze([e, e, Object.freeze({ ...e, extra: '合成附注' })]);
  const s = Object.freeze(span());
  const result = single(events, s);
  for (const p of result.windowAudit) {
    assert.deepEqual(Object.keys(p).sort(), ['conflicts', 'duplicates', 'index', 'raw']);
    assert.ok(Object.values(p).every(n => Number.isSafeInteger(n) && n >= 0));
  }
  assert.doesNotMatch(JSON.stringify(result), /eventId|981234|合成附注/);
  result.windowAudit[1].raw = -1;
  assert.equal(single(events, s).windowAudit[1].raw, 2);
  assert.equal(result.minutes[1].raw, 2);
});

// 独立参考仅接收本场范围内的有效行。先逐行查同号，再逐毫秒统计完整窗口。
function reference(s, rows) {
  const counts = new Map();
  const tagged = rows.map(e => {
    const id = e.eventId;
    const conflict = rows.some(o => o.eventId === id && (o.atMs !== e.atMs || o.kind !== e.kind));
    const repeated = counts.has(id);
    counts.set(id, e.atMs);
    return { t: e.atMs - s.startMs, reason: conflict ? 'conflicts' : repeated ? 'duplicates' : null };
  });
  const series = new Int32Array(s.endMs - s.startMs);
  for (const r of tagged) if (!r.reason) series[r.t]++;
  let peak = 0;
  let from = 0;
  let count = 0;
  for (let i = 0; i < series.length; i++) {
    count += series[i];
    if (i >= minute) count -= series[i - minute];
    if (i + 1 >= minute && count > peak) {
      peak = count;
      from = i + 1 - minute;
    }
  }
  if (!peak) return null;
  const parts = [];
  for (let index = 0; index * minute < series.length; index++) {
    const start = Math.max(index * minute, from);
    const end = Math.min((index + 1) * minute, from + minute);
    if (start >= end) continue;
    const part = { index, raw: 0, duplicates: 0, conflicts: 0 };
    for (const { t, reason } of tagged) {
      if (t < start || t >= end) continue;
      part.raw++;
      if (reason) part[reason]++;
    }
    parts.push(part);
  }
  return { start: s.startMs + from, peak, parts };
}

test('80 轮固定种子，逐毫秒找最早峰值并逐行核对去向，倒序不变', () => {
  let state = 6;
  function random(n) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 4294967296 * n);
  }
  for (let i = 0; i < 80; i++) {
    const length = 59000 + random(130000);
    const s = span(1, length, random(minute));
    const rows = [];
    for (let j = 0; j < 35; j++) {
      const offset = [0, length - 1, random(length), random(length), random(length)][random(5)];
      const e = row(1 + random(38), s.startMs + offset, 1, ['chat', 'sc', 'gift'][random(3)]);
      rows.push(e);
      if (random(3) === 0) rows.push({ ...e });
    }
    const expected = reference(s, rows);
    const actual = single(rows, s);
    assert.deepEqual(actual.windowAudit, expected?.parts ?? null);
    assert.equal(actual.windowPeak?.startMs, expected?.start);
    assert.equal(actual.windowPeak?.count, expected?.peak);
    assert.deepEqual(single(rows.reverse(), s), actual);
  }
});

test('32 场与五万行，窗外的同号冲突不重复扣减，至多每场两项', () => {
  const length = 315 * minute;
  const spans = Array.from({ length: LIMITS.sessions }, (_, i) => span(i + 1, length));
  const events = [];
  for (let i = 0; i < 12500; i++) {
    const id = 1 + i % spans.length;
    const e = row(1, length - 1, id);
    events.push(e, { ...e }, row(2, length - 2, id), row(2, length - minute - 1, id));
  }
  assert.equal(events.length, LIMITS.events);
  const start = performance.now();
  const { sessions, totals } = summarize(spans, events);
  const ms = performance.now() - start;
  const parts = sessions.flatMap(s => s.windowAudit);
  assert.equal(sessions.reduce((sum, s) => sum + s.minutes.length, 0), LIMITS.minutes);
  assert.ok(sessions.every(s => s.windowAudit.length === 1 && s.windowAudit[0].index === 314));
  assert.equal(totals.conflicts, 25000);
  assert.equal(totals.count, 32);
  assert.deepEqual(['raw', 'duplicates', 'conflicts'].map(key =>
    parts.reduce((sum, part) => sum + part[key], 0)), [37500, 24968, 12500]);
  console.log('32 场 / 50,000 行 / 10,080 段，含窗内核对的全量聚合', ms.toFixed(1), 'ms');
});
