'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize, LIMITS } = require('./stats.js');
const makeReviewSample = require('./sample.js');
const buildPeakIndex = require('./peak-index.js');
const minute = 60000;
const base = Date.UTC(2026, 11, 31, 15, 48, 33, 987);
const span = duration => ({ id: 1, startMs: base, endMs: base + duration });
const event = (eventId, offset, kind = 'chat') => ({ sessionId: 1, eventId, atMs: base + offset, kind });
const session = (duration, events) => summarize([span(duration)], events).sessions[0];
let passed = 0;

function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

function verify(s, expected) {
  const result = buildPeakIndex(s);
  assert.equal(result.aligned, true);
  assert.deepEqual(result.indices, expected);
  assert.deepEqual([...result.ranks], expected.map((index, i) => [index, i + 1]));
}

test('内置三场分别有一处、同页两处和零处，序号按场重置', () => {
  const { spans, events } = makeReviewSample();
  const [first, second, third] = summarize(spans, events).sessions;
  verify(first, [8]);
  verify(second, [13, 19]);
  verify(third, []);
});

test('跨年四处峰含 1 毫秒尾段，排除重放尖峰和跨页冲突，逆序结果不变', () => {
  const indices = [2, 11, 12, 24];
  const entries = indices.flatMap((index, i) => [1, 2, 3].map(n => event(i * 3 + n, index * minute)));
  entries.push(...Array(8).fill(event(20, minute)), event(21, 12 * minute), event(21, 24 * minute));
  for (const rows of [entries, entries.slice().reverse()]) {
    const s = session(24 * minute + 1, rows);
    assert.deepEqual(s.rawPeak, { index: 1, count: 8, ties: 1 });
    assert.deepEqual([s.stats.raw, s.stats.duplicates, s.stats.conflicts, s.stats.count], [22, 7, 2, 13]);
    verify(s, indices);
  }
});

test('边界左右各一次，连续峰跨过两段，固定峰不合并，终点不计', () => {
  const s = session(2 * minute, [event(1, 59999), event(2, 60000), event(2, 120000)]);
  assert.equal(s.windowPeak.count, 2);
  assert.equal(s.peak.count, 1);
  verify(s, [0, 1]);
  const short = session(1, [event(1, 0), event(1, 0), event(2, 1)]);
  assert.equal(short.windowPeak, null);
  verify(short, [0]);
});

test('零次和同号异类全冲突不产生并列，整场追溯能消掉首段尖峰', () => {
  verify(session(2 * minute, []), []);
  verify(session(1, [event(1, 0), event(1, 0, 'sc')]), []);
  const s = session(13 * minute, [
    event(1, 0), event(1, 0), event(2, minute), event(3, 12 * minute), event(1, 12 * minute)
  ]);
  assert.equal(s.minutes[0].count, 0);
  assert.equal(s.stats.conflicts, 3);
  verify(s, [1, 12]);
});

test('同一开场重叠、跨场复用编号，各自确定并列和分母', () => {
  const spans = [span(2 * minute), { ...span(3 * minute), id: 2 }];
  const a = [event(1, 0), event(2, minute)];
  const b = [event(1, 0), event(2, 0), event(3, 2 * minute)].map(e => ({ ...e, sessionId: 2 }));
  const { totals, sessions } = summarize(spans, b.concat(a));
  assert.equal(totals.perMinute, 1);
  verify(sessions[0], [0, 1]);
  verify(sessions[1], [0]);
});

test('总数、峰高、首段和并列数矛盾均拒绝，不把旧字段缺失视为零', () => {
  for (const change of [
    s => { s.peak.index = 2; }, s => { s.peak.ties--; }, s => { s.peak.count++; },
    s => { s.peak = null; }, s => { delete s.peak; }, s => { s.stats.count++; },
    s => { s.stats.raw--; }, s => { s.stats.durationMs--; }, s => { s.minutes.pop(); },
    s => { delete s.minutes[0]; },
    s => { s.minutes[0].count = 0.5; s.minutes[2].count = 1.5; },
    s => { s.minutes[1].count = -1; s.minutes[0].count++; },
    s => { s.minutes[0].raw--; s.minutes[1].raw++; },
    s => { s.minutes[1].count = NaN; }, s => { s.minutes[1].raw = Infinity; }
  ]) {
    const s = session(2 * minute + 1, [event(1, 0), event(2, 2 * minute)]);
    change(s);
    assert.equal(buildPeakIndex(s), null);
  }
  assert.equal(buildPeakIndex({ ...session(1, []), peak: { index: 0, count: 0, ties: 1 } }), null);
  assert.equal(buildPeakIndex(null), null);
});

test('即使只有非峰值段的时间错位也停止按时间定位，分段次数仍可核对', () => {
  for (const edit of [s => { s.minutes[2].endMs++; }, s => { s.minutes[1].startMs--; }]) {
    const s = session(2 * minute + 1, [event(1, 0), event(2, 2 * minute)]);
    edit(s);
    const result = buildPeakIndex(s);
    assert.equal(result.aligned, false);
    assert.deepEqual(result.indices, [0, 2]);
  }
});

test('只读冻结的分钟汇总，只返回段下标、顺序和时间核对标记，重算相互独立', () => {
  const s = session(minute * 2, [event(956718, 0), event(2, minute)]);
  s.minutes[0].note = '合成附注';
  Object.defineProperty(s, 'events', { get() { assert.fail('不可读取原始行'); } });
  s.minutes.forEach(Object.freeze);
  [s, s.stats, s.peak, s.minutes].forEach(Object.freeze);
  const result = buildPeakIndex(s);
  assert.deepEqual(Object.keys(result).sort(), ['aligned', 'indices', 'ranks']);
  assert.deepEqual(result.indices, [0, 1]);
  assert.deepEqual([...result.ranks], [[0, 1], [1, 2]]);
  result.indices.pop();
  result.ranks.clear();
  verify(s, [0, 1]);
});

test('96 场固定种子样本，以同号逐行比较和直接分段独立验算，倒序重放一致', () => {
  let seed = 9;
  const random = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * n);
  };
  let tied = 0;
  let empty = 0;
  for (let trial = 0; trial < 96; trial++) {
    const size = [1, 2, 11, 12, 13, 24, 25, 49][trial % 8];
    const duration = (size - 1) * minute + [1, 59999, 60000, 1 + random(minute)][trial % 4];
    const rows = [];
    const groups = trial % 9 ? 1 + random(45) : 0;
    for (let id = 1; id <= groups; id++) {
      const offset = [random(duration), random(size) * minute, duration - 1][random(3)];
      const row = event(id, offset, ['sc', 'gift', 'chat'][random(3)]);
      rows.push(row);
      if (random(2)) rows.push({ ...row }, { ...row });
      if (!random(4)) rows.push(event(id, random(duration)));
      if (!random(6)) rows.push({ ...row, kind: row.kind === 'chat' ? 'sc' : 'chat' });
    }
    rows.push(event(1, -1), event(1, duration), event(0, 0), { ...event(1, 0), sessionId: 2 });
    // 参照直接比较每行的全部同号行。只选一致组的首行，不使用统计器的分钟表和峰值。
    const inside = rows.filter(r => r.sessionId === 1 && r.eventId > 0 && r.atMs >= base && r.atMs < base + duration);
    const kept = inside.filter((row, i) => inside.every((other, j) => other.eventId !== row.eventId
      || (j >= i && row.atMs === other.atMs && row.kind === other.kind)));
    const counts = Array.from({ length: size }, (_, i) => kept.filter(row =>
      row.atMs >= base + i * minute && row.atMs < base + (i + 1) * minute).length);
    const largest = Math.max(...counts);
    const expected = counts.flatMap((n, i) => n && n === largest ? [i] : []);
    if (expected.length > 1) tied++;
    if (!expected.length) empty++;
    for (const order of [rows, rows.slice().reverse()]) {
      const s = session(duration, order);
      assert.deepEqual(s.minutes.map(b => b.count), counts);
      verify(s, expected);
    }
  }
  assert.ok(tied && empty);
  console.log('参照 96 场，并列 ' + tied + ' 场，无峰 ' + empty + ' 场');
});

test('48 小时与 50000 行上限，2880 段全部并列，重放只抬高校正前峰值', () => {
  const size = LIMITS.perSession;
  const each = Math.floor(LIMITS.events / size);
  const events = Array.from({ length: size * each }, (_, i) => event(i + 1, (i % size) * minute));
  while (events.length < LIMITS.events) events.push(events[0]);
  const s = session(size * minute, events);
  assert.equal(s.stats.duplicates, LIMITS.events - size * each);
  assert.equal(s.rawPeak.ties, 1);
  assert.equal(s.peak.ties, size);
  assert.equal(s.peak.count, each);
  verify(s, Array.from({ length: size }, (_, i) => i));
  const times = [];
  for (let n = 0; n < 11; n++) {
    const start = performance.now();
    const result = buildPeakIndex(s);
    times.push(performance.now() - start);
    assert.equal(result.ranks.get(size - 1), size);
  }
  times.sort((a, b) => a - b);
  console.log('容量 ' + s.stats.raw + ' 行，' + size + ' 处并列，每段 ' + each
    + ' 次，单场索引 11 次中位数 ' + times[5].toFixed(3) + ' ms');
});
