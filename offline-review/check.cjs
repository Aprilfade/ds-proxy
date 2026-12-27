'use strict';

const assert = require('node:assert/strict');
const { summarize } = require('./stats.js');
const minute = 60000;
const span = (id, startMs = 0, endMs = 2 * minute) => ({ id, startMs, endMs });
const event = (eventId, atMs, sessionId = 1, kind = 'chat') => ({ sessionId, eventId, atMs, kind });
let passed = 0;
function test(title, run) {
  run();
  passed++;
  console.log('通过', passed, title);
}

test('复现样本校正后峰值移到第 2 分钟，跨场复用编号不合并', () => {
  const rows = [event(1, 0), event(2, minute), event(3, 61000), event(1, 0),
    event(1, 0), event(1, 120000, 2)];
  const { sessions, totals } = summarize([span(2, 120000, 180000), span(1)], rows);
  assert.equal(totals.rows, 6);
  assert.equal(totals.count, 4);
  assert.equal(totals.duplicates, 2);
  assert.deepEqual(sessions[0].minutes.map(b => [b.raw, b.count]), [[3, 1], [2, 2]]);
  assert.deepEqual(sessions[0].rawPeak, { index: 0, count: 3, ties: 1 });
  assert.deepEqual(sessions[0].peak, { index: 1, count: 2, ties: 1 });
  assert.equal(sessions[1].stats.count, 1);
});

test('同一时刻不同编号都保留，同号异时或异类整组排除，倒序一致', () => {
  const rows = [event(1, 1), event(2, 1), event(3, 1), event(3, 1), event(3, 60001),
    event(4, 2), event(4, 2, 1, 'gift'), event(5, 1, 1, 'sc')];
  const a = summarize([span(1)], rows);
  assert.deepEqual(a, summarize([span(1)], rows.slice().reverse()));
  assert.equal(a.totals.conflicts, 5);
  assert.equal(a.totals.conflictGroups, 2);
  assert.equal(a.totals.duplicates, 0);
  assert.equal(a.totals.count, 3);
  assert.deepEqual(a.totals.kinds, { chat: 2, gift: 0, sc: 1 });
});

test('左闭右开，空分钟补零，尾段按真实时长，越界不污染同号', () => {
  const start = 12345;
  const end = start + 150000;
  const rows = [start - 1, start, start + 59999, end - 1, end].map((t, i) => event(i || 1, t));
  const { sessions: [s] } = summarize([span(1, start, end)], rows);
  assert.deepEqual(s.minutes.map(b => b.count), [2, 0, 1]);
  assert.equal(s.minutes[2].endMs, end);
  assert.equal(s.stats.outside, 2);
  assert.equal(s.stats.perMinute, 1.2);
});

test('场均速率按总时长加权，重叠场次按显式编号归属', () => {
  const r = summarize([span(2, 0, 3 * minute), span(1, 0, minute)], [event(1, 1), event(1, 1, 2)]);
  assert.deepEqual(r.sessions.map(s => s.id), [1, 2]);
  assert.equal(r.totals.perMinute, 0.5);
  assert.equal(r.totals.durationMs, 240000);
});

test('无样本无分母，空场无峰值，并列时展示最早及并列数', () => {
  assert.equal(summarize([], []).totals.perMinute, null);
  const s = summarize([span(1)], []).sessions[0];
  assert.equal(s.peak, null);
  assert.equal(s.rawPeak, null);
  assert.equal(s.stats.perMinute, 0);
  const t = summarize([span(1)], [event(1, 60000), event(2, 0)]).sessions[0];
  assert.deepEqual(t.peak, { index: 0, count: 1, ties: 2 });
});

test('无归属、不合规和场外行分开对账，不带出样本附加字段', () => {
  const marker = '多余内容不应出现在输出中';
  const rows = [null, event(1, 1, 77), event(2, 1, '1'), {}, event(1, -1),
    event(1, 1.5), event(0, 5), event(3, NaN), event(1, '0'), event(1, 1, 1, 'other'),
    { ...event(1, 0), extra: marker }, event(1, 120000), event(923451, 0, 1, 'gift')];
  const result = summarize([span(1)], rows);
  const { totals: t } = result;
  assert.equal(t.rows, 13);
  assert.equal(t.unassigned, 4);
  assert.equal(t.invalid, 7);
  assert.equal(t.outside, 1);
  assert.equal(t.raw, 1);
  assert.equal(t.kinds.gift, 1);
  assert.ok(!JSON.stringify(result).includes(marker));
  assert.ok(!/eventId|923451|groups/.test(JSON.stringify(result)));
  assert.throws(() => summarize([{ ...span(1), extra: marker }], []),
    err => err instanceof RangeError && !err.message.includes(marker));
});

test('无效场次、重复编号、过量样本和极长跨度拒绝发布，不静默截断', () => {
  for (const spans of [[span(1), span(1)], [span(0)], [span(1, 2, 2)], [span(1, 2, 1)],
    [span(1, 1, Infinity)], [span(1, 0, 2880 * minute + 1)], [span(1, 0, 1e15)],
    Array.from({ length: 33 }, (_, i) => span(i + 1)),
    Array.from({ length: 4 }, (_, i) => span(i + 1, 0, 2880 * minute))]) {
    assert.throws(() => summarize(spans, []), RangeError);
  }
  assert.throws(() => summarize([], new Array(50001)), RangeError);
  assert.throws(() => summarize(null, []), RangeError);
  assert.throws(() => summarize([], {}), RangeError);
});

test('一毫秒窗口、冻结输入和全部冲突的反例', () => {
  const spans = Object.freeze([Object.freeze(span(1, 1, 2))]);
  const rows = Object.freeze([Object.freeze(event(1, 1)), Object.freeze(event(1, 2))]);
  const r = summarize(spans, rows);
  assert.equal(r.totals.count, 1);
  assert.equal(r.totals.perMinute, 60000);
  assert.deepEqual(r, summarize(spans, rows));
  const c = summarize(spans, [event(1, 1), event(1, 1, 1, 'sc')]).sessions[0];
  assert.equal(c.stats.conflicts, 2);
  assert.equal(c.peak, null);
  assert.equal(c.rawPeak.count, 2);
});

function reconcile({ sessions, totals }) {
  assert.equal(totals.rows, sessions.reduce((n, s) => n + s.stats.rows, totals.unassigned));
  for (const t of [totals, ...sessions.map(s => s.stats)]) {
    assert.equal(t.rows, (t.unassigned || 0) + t.invalid + t.outside + t.raw);
    assert.equal(t.raw, t.duplicates + t.conflicts + t.count);
    assert.equal(t.count, t.kinds.chat + t.kinds.gift + t.kinds.sc);
  }
  for (const { stats, minutes } of sessions) {
    for (const k of ['count', 'raw']) assert.equal(minutes.reduce((n, b) => n + b[k], 0), stats[k]);
    assert.equal(minutes.reduce((n, b) => n + b.endMs - b.startMs, 0), stats.durationMs);
  }
}

test('固定种子重放、乱序与冲突，对照逐行穷举参考值', () => {
  let seed = 7;
  function random(n) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * n);
  }
  for (let round = 0; round < 80; round++) {
    const spans = [span(1, 11, 177000), span(2, 1000, 191000)];
    const rows = [];
    for (let i = 0; i < 70; i++) {
      const e = event(1 + random(35), random(240000), 1 + random(2), ['sc', 'chat', 'gift'][random(3)]);
      rows.push(e);
      if (random(3) === 0) rows.push({ ...e });
    }
    const result = summarize(spans, rows);
    reconcile(result);
    assert.deepEqual(result, summarize(spans.slice().reverse(), rows.slice().reverse()));
    for (const s of result.sessions) {
      const inside = rows.filter(e => e.sessionId === s.id && e.atMs >= s.startMs && e.atMs < s.endMs);
      // 独立参考值逐行比对同号的所有行，不依赖分组表或分钟下标公式。
      const keep = inside.filter((e, i) =>
        inside.every((x, j) => x.eventId !== e.eventId || (x.atMs === e.atMs && x.kind === e.kind && j >= i)));
      const perBucket = (rows, b) => rows.filter(e => e.atMs >= b.startMs && e.atMs < b.endMs).length;
      const corrected = [];
      for (const b of s.minutes) {
        assert.equal(b.raw, perBucket(inside, b));
        corrected.push(perBucket(keep, b));
      }
      assert.deepEqual(s.minutes.map(b => b.count), corrected);
      const max = Math.max(...corrected);
      assert.deepEqual(s.peak, max ? { count: max, index: corrected.indexOf(max),
        ties: corrected.filter(n => n === max).length } : null);
    }
  }
});

test('容量上界合成压力核验，记录单进程耗时', () => {
  const { performance } = require('node:perf_hooks');
  const spans = Array.from({ length: 7 }, (_, i) => span(i + 1, 0, 1440 * minute));
  const rows = Array.from({ length: 50000 }, (_, i) => event(i + 1, i * 1700, 1 + i % 7));
  const start = performance.now();
  const result = summarize(spans, rows);
  const elapsed = performance.now() - start;
  reconcile(result);
  assert.equal(result.totals.count, 50000);
  assert.equal(result.sessions.flatMap(s => s.minutes).length, 10080);
  console.log('50,000 行 / 10,080 个分钟区间，聚合耗时 ' + elapsed.toFixed(1) + ' ms');
});
