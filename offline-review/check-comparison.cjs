'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize, LIMITS } = require('./stats.js');
const makeSample = require('./sample.js');
const compare = require('./peak-comparison.js');
const minute = 60000;
const start = Date.UTC(2026, 11, 31, 15, 58, 33, 987);
const span = (duration, id = 1) => ({ id, startMs: start, endMs: start + duration });
const event = (eventId, offset, kind = 'chat') => ({ sessionId: 1, eventId, atMs: start + offset, kind });
const single = (duration, events) => summarize([span(duration)], events).sessions[0];
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('内置首场的排除量来自同一段，次场保留两峰，空场没有分母', () => {
  const { spans, events } = makeSample();
  const [a, b, c] = summarize(spans, events).sessions.map(compare);
  assert.deepEqual(a, { rawPeak: { index: 1, count: 24, ties: 1 }, firstCount: 6, shared: 0, rebuilt: false });
  assert.deepEqual(b, { rawPeak: { index: 13, count: 15, ties: 2 }, firstCount: 15, shared: 2, rebuilt: false });
  assert.deepEqual(c, { rawPeak: null, firstCount: 0, shared: 0, rebuilt: false });
});

test('较晚的重放取代此前两处原峰，必须一并清除旧交集', () => {
  const rows = [event(1, 0), event(2, 1), event(3, 60000), event(4, 60000),
    event(5, 120000), event(5, 120000), event(5, 120000)];
  for (const order of [rows, rows.slice().reverse()]) {
    const s = single(120001, order);
    assert.deepEqual(s.peak, { index: 0, count: 2, ties: 2 });
    assert.deepEqual(compare(s), {
      rawPeak: { index: 2, count: 3, ties: 1 }, firstCount: 1, shared: 0, rebuilt: false
    });
  }
});

test('同号异时跨到末段，整组与组内重放按各自时刻隔离，恰在终点的行先排除', () => {
  const s = single(720001, [event(1, 0), event(1, 0), event(1, 720000), event(2, 720000),
    event(2, 720001), event(0, 0), event(3, -1)]);
  assert.deepEqual([s.stats.raw, s.stats.conflicts, s.stats.duplicates, s.stats.outside, s.stats.invalid], [4, 3, 0, 2, 1]);
  assert.deepEqual(compare(s), {
    rawPeak: { index: 0, count: 2, ties: 2 }, firstCount: 0, shared: 1, rebuilt: false
  });
  assert.equal(s.minutes[12].endMs - s.minutes[12].startMs, 1);
});

test('同号异类全冲突有原峰无计入峰，重叠场次复用编号可独立计数', () => {
  const rows = [event(1, 0), event(1, 0, 'gift'), event(2, 60000), event(2, 60000, 'sc'),
    { ...event(1, 0), sessionId: 2 }, { ...event(1, 0), sessionId: 3 }];
  const { sessions, totals } = summarize([span(1, 2), span(120000)], rows);
  const [a, b] = sessions.map(compare);
  assert.deepEqual([a.rawPeak.ties, a.shared, a.firstCount, sessions[0].peak], [2, 0, 0, null]);
  assert.deepEqual([b.rawPeak.ties, b.shared, b.firstCount, sessions[1].windowPeak], [1, 1, 1, null]);
  assert.deepEqual([totals.durationMs, totals.count, totals.unassigned], [120001, 1, 1]);
});

test('相邻毫秒分到两个固定段，连续峰跨界不改变原峰分母', () => {
  const s = single(120000, [event(1, 59999), event(1, 59999), event(2, 60000)]);
  assert.equal(s.windowPeak.count, 2);
  assert.equal(s.peak.ties, 2);
  assert.deepEqual(compare(s), {
    rawPeak: { index: 0, count: 2, ties: 1 }, firstCount: 1, shared: 1, rebuilt: false
  });
});

test('只修复原峰摘要，分段时间、合计或计入峰矛盾时拒绝作比较', () => {
  const sample = () => single(60001, [event(1, 0), event(1, 0), event(2, 60000)]);
  for (const change of [
    s => { delete s.rawPeak; }, s => { s.rawPeak = null; }, s => { s.rawPeak.index++; },
    s => { s.rawPeak.count = 9; }, s => { s.rawPeak.ties++; }
  ]) {
    const s = sample();
    change(s);
    assert.deepEqual(compare(s), {
      rawPeak: { index: 0, count: 2, ties: 1 }, firstCount: 1, shared: 1, rebuilt: true
    });
  }
  for (const change of [
    s => { s.stats.raw++; }, s => { s.stats.count--; }, s => { s.stats.durationMs++; },
    s => { s.minutes.pop(); }, s => { s.minutes[0].endMs--; }, s => { delete s.minutes[1].startMs; },
    s => { s.minutes[1].raw = 0; }, s => { s.minutes[0].raw = 1.5; },
    s => { s.minutes[0].count = -1; }, s => { s.minutes[1].count = NaN; },
    s => { s.peak = null; }, s => { delete s.peak; }, s => { s.peak.index++; },
    s => { s.peak.count++; }, s => { s.peak.ties--; }
  ]) {
    const s = sample();
    change(s);
    assert.equal(compare(s), null);
  }
  assert.equal(compare(null), null);
});

test('冻结输入、附加字段、禁止读取原始事件和返回值隔离', () => {
  const s = single(1, [event(876543, 0)]);
  s.rawPeak.note = '合成附注';
  Object.defineProperty(s, 'events', { get() { assert.fail('不读取原始行'); } });
  [s, s.minutes, s.minutes[0], s.stats, s.peak, s.rawPeak].forEach(Object.freeze);
  const result = compare(s);
  result.rawPeak.count++;
  assert.deepEqual(compare(s), {
    rawPeak: { index: 0, count: 1, ties: 1 }, firstCount: 1, shared: 1, rebuilt: false
  });
});

test('穷举四段重放分布，用输入构造的两个峰段集合独立核对交集', () => {
  // 每项是 [有效行数, 不同事件数]。各段互不复用编号。
  const pairs = [[0, 0], [1, 1], [2, 1], [2, 2], [3, 1], [3, 2], [3, 3]];
  const peaks = values => values.flatMap((n, i) => n && n === Math.max(...values) ? [i] : []);
  let partial = 0;
  for (let code = 0; code < pairs.length ** 4; code++) {
    const layout = Array.from({ length: 4 }, (_, i) => pairs[Math.floor(code / pairs.length ** i) % pairs.length]);
    const rows = layout.flatMap(([raw, n], i) =>
      Array.from({ length: raw }, (_, j) => event(i * 3 + j % n + 1, i * minute)));
    const before = peaks(layout.map(pair => pair[0]));
    const after = peaks(layout.map(pair => pair[1]));
    const shared = before.filter(i => after.includes(i)).length;
    if (shared && shared < before.length) partial++;
    const first = before[0];
    const result = compare(single(180001, rows.reverse()));
    assert.deepEqual(result, {
      rawPeak: before.length ? { index: first, count: layout[first][0], ties: before.length } : null,
      firstCount: before.length ? layout[first][1] : 0, shared, rebuilt: false
    });
  }
  assert.ok(partial > 0);
  console.log('参照 ' + pairs.length ** 4 + ' 种分布，其中部分保留 ' + partial + ' 种');
});

test('单场 48 小时和 50000 行，原峰独占首段，校正后全场并列', () => {
  const size = LIMITS.perSession;
  const each = Math.floor(LIMITS.events / size);
  const rows = Array.from({ length: size * each }, (_, i) => event(i + 1, i % size * minute));
  while (rows.length < LIMITS.events) rows.push(rows[0]);
  const s = single(size * minute, rows);
  assert.equal(s.peak.ties, size);
  const times = [];
  for (let n = 0; n < 11; n++) {
    const begin = performance.now();
    const result = compare(s);
    times.push(performance.now() - begin);
    assert.deepEqual([result.rawPeak.count, result.rawPeak.ties, result.firstCount, result.shared], [1057, 1, 17, 1]);
  }
  times.sort((a, b) => a - b);
  console.log('容量 50000 行 2880 段，对照 11 次中位数 ' + times[5].toFixed(3) + ' ms');
});
