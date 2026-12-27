'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize } = require('./stats.js');
const minute = 60000;
const span = (id, endMs = 13 * minute, startMs = 0) => ({ id, startMs, endMs });
const row = (eventId, atMs, sessionId = 1, kind = 'chat') => ({ sessionId, eventId, atMs, kind });
const reasons = b => [b.duplicates, b.conflicts];
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('相同的全场数字和峰值变化，端点分钟的排除原因相反', () => {
  function build(flip) {
    const x = row(flip ? 4 : 1, flip ? 720000 : 0);
    const y = flip ? 0 : 720000;
    const rows = [row(1, 0), row(2, minute), row(3, minute + 1), row(4, 720000),
      x, x, x, row(5, y), row(5, y), row(5, y + 1)];
    return summarize([span(1)], rows).sessions[0];
  }
  const a = build(false);
  const b = build(true);
  const previous = s => ({
    ...s, minutes: s.minutes.map(({ duplicates, conflicts, ...bucket }) => bucket)
  });
  assert.deepEqual(previous(a), previous(b));
  assert.deepEqual([a.rawPeak.index, a.peak.index], [0, 1]);
  assert.deepEqual([reasons(a.minutes[0]), reasons(a.minutes[12])], [[3, 0], [0, 3]]);
  assert.deepEqual([reasons(b.minutes[0]), reasons(b.minutes[12])], [[0, 3], [3, 0]]);
});

function checkTotals(s) {
  for (const key of ['count', 'raw', 'duplicates', 'conflicts']) {
    assert.equal(s.minutes.reduce((sum, b) => sum + b[key], 0), s.stats[key]);
  }
  for (const b of s.minutes) {
    assert.equal(b.raw, b.count + b.duplicates + b.conflicts);
    assert.ok(reasons(b).every(n => Number.isSafeInteger(n) && n >= 0));
  }
}

test('内置开场冲突与重放逐分钟对账，不改变原有开场和连续峰值', () => {
  const { spans, events } = require('./sample.js')();
  const { sessions, totals } = summarize(spans, events);
  sessions.forEach(checkTotals);
  const a = sessions[0];
  assert.deepEqual(a.minutes.flatMap((b, i) => b.raw > b.count ? [[i + 1, ...reasons(b)]] : []),
    [[2, 18, 0], [5, 0, 1], [8, 0, 1]]);
  assert.equal(a.stats.conflictGroups, 1);
  assert.equal(a.openings[5].count, 30);
  assert.equal(a.windowPeak.count, 30);
  assert.deepEqual([totals.count, totals.duplicates, totals.conflicts], [227, 18, 2]);
});

test('跨三段的同号冲突连同完全相同的行全部隔离，保留同毫秒异号', () => {
  const t = 12345;
  const rows = [row(1, t), row(1, t), row(1, t + minute), row(1, t + 2 * minute),
    row(2, t), row(2, t), row(3, t), row(4, t + minute), row(4, t + minute, 1, 'gift')];
  const spans = [span(1, t + 2 * minute + 1, t)];
  const result = summarize(spans, rows);
  const s = result.sessions[0];
  assert.deepEqual(s.minutes.map(reasons), [[1, 2], [0, 3], [0, 1]]);
  assert.deepEqual(s.minutes.map(b => b.count), [2, 0, 0]);
  assert.equal(s.stats.conflictGroups, 2);
  assert.equal(s.minutes[2].endMs - s.minutes[2].startMs, 1);
  checkTotals(s);
  assert.deepEqual(result, summarize(spans, rows.reverse()));
});

test('场外、无效及无归属行不参与归因，重叠场次复用编号互不影响', () => {
  const spans = [span(1, 60001, 1), span(2, 60001, 1)];
  const rows = [row(1, 0), row(1, 1), row(1, 1), row(1, 60001), row(1, 9, 1, 'other'),
    row(1, 1, 2), row(1, 60000, 2), row(1, 2, 3), null];
  const { sessions, totals } = summarize(spans, rows);
  assert.deepEqual(sessions.map(s => reasons(s.minutes[0])), [[1, 0], [0, 2]]);
  assert.deepEqual([totals.outside, totals.invalid, totals.unassigned], [2, 1, 2]);
  sessions.forEach(checkTotals);
});

test('空场和全冲突场的零值可区分，冻结输入只返回分段合计', () => {
  const marker = '合成附加字段';
  const rows = Object.freeze([row(941009, 0), row(941009, 0, 1, 'sc'),
    { ...row(2, 0), extra: marker }].map(Object.freeze));
  const spans = Object.freeze([span(1, 1), span(2, 1)].map(Object.freeze));
  const result = summarize(spans, rows);
  assert.deepEqual(result, summarize(spans, rows));
  assert.deepEqual(result.sessions.map(s => reasons(s.minutes[0])), [[0, 2], [0, 0]]);
  assert.ok(result.sessions.every(s => !s.peak && !s.windowPeak));
  assert.deepEqual(Object.keys(result.sessions[0].minutes[0]).sort(),
    ['conflicts', 'count', 'duplicates', 'endMs', 'raw', 'startMs']);
  assert.ok(!/941009|eventId|atMs|合成附加字段/.test(JSON.stringify(result)));
});

test('80 组固定种子样本，按行独立判定每次排除并核对乱序结果', () => {
  let seed = 73;
  function next(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 4294967296);
  }
  const spans = [span(1, 180001, 123), span(2, 200002, 4567)];
  for (let round = 0; round < 80; round++) {
    const rows = [];
    for (let i = 0; i < 60; i++) {
      const r = row(next(24) + 1, next(210000), next(2) + 1, ['chat', 'gift', 'sc'][next(3)]);
      rows.push(r);
      if (next(2)) rows.push({ ...r });
    }
    const result = summarize(spans, rows);
    assert.deepEqual(result, summarize(spans.slice().reverse(), rows.slice().reverse()));
    for (const s of result.sessions) {
      checkTotals(s);
      const inside = rows.filter(r => r.sessionId === s.id && r.atMs >= s.startMs && r.atMs < s.endMs);
      // 逐行与整场比较，不用生产分组表，也不通过原始行数相减推断冲突。
      const labels = inside.map((r, i) => {
        if (inside.some(x => x.eventId === r.eventId && (x.atMs !== r.atMs || x.kind !== r.kind))) return 'conflicts';
        return inside.findIndex(x => x.eventId === r.eventId) < i ? 'duplicates' : 'count';
      });
      for (const b of s.minutes) {
        for (const key of ['count', 'duplicates', 'conflicts']) {
          const expected = inside.filter((r, i) => r.atMs >= b.startMs && r.atMs < b.endMs && labels[i] === key);
          assert.equal(b[key], expected.length);
        }
      }
    }
  }
});

test('50,000 行和 10,080 段，跨段冲突及集中重放在容量上限守恒', () => {
  const spans = Array.from({ length: 7 }, (_, i) => span(i + 1, 1440 * minute));
  const rows = Array.from({ length: 50000 }, (_, i) =>
    i < 25000 ? row(1, i % 1440 * minute, 1 + i % 7) : row(2, 0, 1 + i % 7));
  const start = performance.now();
  const { sessions, totals } = summarize(spans, rows);
  const elapsed = performance.now() - start;
  sessions.forEach(checkTotals);
  assert.equal(sessions.reduce((sum, s) => sum + s.minutes.length, 0), 10080);
  assert.deepEqual([totals.count, totals.duplicates, totals.conflicts, totals.conflictGroups], [7, 24993, 25000, 7]);
  console.log('50,000 行 / 10,080 段，含分段归因的全量聚合 ' + elapsed.toFixed(1) + ' ms');
});
