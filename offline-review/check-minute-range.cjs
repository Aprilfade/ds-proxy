'use strict';

const assert = require('node:assert/strict');
const { describe } = require('./minute-range.js');
const { summarize } = require('./stats.js');
const day = 86400000;
const minute = 60000;
const limit = Date.UTC(2100, 0, 1);
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

function checkTimes(pair, start, end) {
  for (const [point, ms] of [[pair.start, start], [pair.end, end]]) {
    assert.match(point.dateTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?\+08:00$/);
    assert.equal(Date.parse(point.dateTime), ms);
    assert.equal(point.text.includes('.'), ms % 1000 !== 0);
  }
}

test('模块独立产生带时区的起止，时间上下界的 1 毫秒可逆', () => {
  for (const [startMs, first, last] of [
    [0, '1970-01-01 08:00:00', '08:00:00.001'],
    [limit - 1, '2100-01-01 07:59:59.999', '08:00:00']
  ]) {
    const b = { startMs, endMs: startMs + 1 };
    const pair = describe(b, 0, b);
    assert.ok(pair);
    checkTimes(pair, startMs, startMs + 1);
    assert.equal(pair.start.text, first);
    assert.equal(pair.end.text, last);
  }
});

test('从 1970 到 2099 年每个本地午夜，两端日期与相邻日历日一致', () => {
  let cuts = 0;
  let years = 0;
  let leaps = 0;
  // UTC 16 时正好是东八区次日零时，直接用 UTC 当天和次日的日期对照。
  for (let cut = 16 * 3600000; cut < limit; cut += day) {
    const first = new Date(cut).toISOString().slice(0, 10);
    const last = new Date(cut + day).toISOString().slice(0, 10);
    const b = { startMs: cut - 1, endMs: cut };
    const pair = describe(b, 0, b);
    assert.equal(pair.start.text, first + ' 23:59:59.999');
    assert.equal(pair.end.text, last + ' 00:00:00');
    checkTimes(pair, cut - 1, cut);
    cuts++;
    if (first.endsWith('12-31')) years++;
    if (first.endsWith('02-29')) leaps++;
  }
  assert.deepEqual([cuts, years, leaps], [47482, 130, 32]);
});

test('闰日末第 13 段从 1 到 60000 毫秒逐一核对，同日省略终点日期，跨日保留', () => {
  const startMs = Date.UTC(2024, 1, 29, 15, 47, 30, 1);
  const start = startMs + 12 * minute;
  for (let d = 1; d <= minute; d++) {
    const endMs = start + d;
    const pair = describe({ startMs, endMs }, 12, { startMs: start, endMs });
    checkTimes(pair, start, endMs);
    assert.equal(pair.start.text, '2024-02-29 23:59:30.001');
    const expected = pair.end.dateTime.slice(0, -6).replace('T', ' ');
    if (d < 29999) assert.equal(pair.end.text, expected.slice(11));
    else {
      assert.ok(pair.end.text.startsWith('2024-03-01 '));
      assert.equal(pair.end.text, expected);
    }
  }
});

test('无效场次、不存在的段、相邻段冒用、错移和补齐短尾都不给出时间', () => {
  const s = { startMs: 1, endMs: 120002 };
  const b = { startMs: 120001, endMs: 120002 };
  for (const other of [
    null, {}, { ...s, startMs: -1 }, { ...s, startMs: 1.5 }, { ...s, startMs: '1' },
    { ...s, endMs: Infinity }, { ...s, endMs: limit + 1 }, { ...s, endMs: 1 }, { ...s, endMs: 0 }
  ]) assert.equal(describe(other, 2, b), null);
  for (const n of [-1, 0, 1, 1.5, 3, NaN, '2', Number.MAX_SAFE_INTEGER]) {
    assert.equal(describe(s, n, b), null);
  }
  for (const other of [
    null, {}, { startMs: 120001 }, { ...b, startMs: 120000 }, { ...b, startMs: '120001' },
    { ...b, endMs: 120001 }, { ...b, endMs: 180001 }, { startMs: 60001, endMs: 120001 }
  ]) assert.equal(describe(s, 2, other), null);
  assert.equal(describe(s, 3, { startMs: 180001, endMs: 120002 }), null);
  checkTimes(describe(s, 2, b), b.startMs, b.endMs);
});

test('同刻两场复用编号，午夜左闭右开，重放、跨年冲突和场外按原段核对', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 59);
  const spans = [2, 1].map(id => ({ id, startMs, endMs: startMs + 60001 }));
  const events = [[1, 1, 59999], [1, 1, 59999], [1, 2, 59999], [1, 2, 60000],
    [1, 3, 60000], [1, 3, 60001], [2, 2, 60000], [2, 2, 60000]]
    .map(([sessionId, eventId, d]) => ({ sessionId, eventId, atMs: startMs + d, kind: 'gift' }));
  const { sessions, totals } = summarize(spans, events.reverse());
  assert.deepEqual([totals.rows, totals.count, totals.duplicates, totals.conflicts, totals.outside], [8, 3, 2, 2, 1]);
  assert.equal(totals.durationMs, 120002);
  assert.equal(totals.perMinute, 3 * minute / 120002);
  const [a, b] = sessions;
  assert.deepEqual(a.minutes.map(m => [m.count, m.duplicates, m.conflicts]), [[1, 1, 1], [1, 0, 1]]);
  assert.deepEqual(b.minutes.map(m => [m.count, m.duplicates, m.conflicts]), [[0, 0, 0], [1, 1, 0]]);
  assert.deepEqual(sessions.map(s => [s.peak.index, s.windowPeak.count]), [[0, 2], [1, 1]]);
  for (const s of sessions) {
    const [left, right] = s.minutes.map((m, i) => describe(s, i, m));
    assert.deepEqual(left.end, right.start);
    assert.equal(right.start.text, '2027-01-01 00:00:00');
    assert.equal(right.end.text, '00:00:00.001');
  }
});

test('只读当前区间一次，冻结汇总和禁止访问的明细不影响末段', () => {
  const endMs = 2880 * minute;
  const block = { enumerable: true, get() { assert.fail('禁止读取非时间字段'); } };
  const s = { startMs: 0, endMs };
  let starts = 0;
  let ends = 0;
  const b = {
    get startMs() { starts++; return endMs - minute; },
    get endMs() { ends++; return endMs; }
  };
  for (const obj of [s, b]) {
    for (const key of ['id', 'eventId', 'events', 'note', 'minutes', 'stats', 'peak', 'raw']) {
      Object.defineProperty(obj, key, block);
    }
    Object.freeze(obj);
  }
  const pair = describe(s, 2879, b);
  checkTimes(pair, endMs - minute, endMs);
  assert.deepEqual([starts, ends], [1, 1]);
  assert.deepEqual(Object.keys(pair), ['start', 'end']);
  for (const point of Object.values(pair)) assert.deepEqual(Object.keys(point).sort(), ['dateTime', 'text']);
});
