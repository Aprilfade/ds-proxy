'use strict';

const assert = require('node:assert/strict');
const { summarize, LIMITS } = require('./stats.js');
const explain = require('./window-absence.js');
const minute = 60000;
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

function single(ms, rows, startMs = Date.UTC(2026, 11, 31, 15, 59)) {
  const spans = [{ id: 1, startMs, endMs: startMs + ms }];
  const events = rows.map(([eventId, offset, kind = 'chat']) =>
    ({ sessionId: 1, eventId, atMs: startMs + offset, kind }));
  return summarize(spans, events).sessions[0];
}

test('是否有完整窗口由观察时长决定，空场、全冲突和末毫秒正计入互为反例', () => {
  for (const ms of [1, 59999, 60000, 60001, 119999, 120000, 720001, LIMITS.perSession * minute]) {
    for (const start of [0, Date.UTC(2100, 0, 1) - ms]) {
      const end = ms - 1;
      const empty = single(ms, [], start);
      const conflict = single(ms, [[1, end], [1, end, 'sc']], start);
      const replay = single(ms, [[1, end], [1, end], [1, ms, 'gift']], start);
      assert.equal(replay.stats.outside, 1);
      assert.equal(replay.stats.duplicates, 1);
      if (ms < minute) {
        for (const s of [empty, conflict, replay]) assert.equal(explain(s), null);
      } else {
        assert.match(explain(empty).reason, /没有输入行/);
        assert.equal(explain(conflict).allConflicts, true);
        assert.equal(replay.windowPeak.count, 1);
        assert.equal(replay.windowPeak.startMs, replay.endMs - minute);
        assert.equal(explain(replay), null);
      }
    }
  }
});

test('同场同号同刻的重放随冲突整组排除，异场同号独立保留，过滤和无归属不混计', () => {
  const spans = [3, 2, 1].map(id => ({ id, startMs: 100, endMs: 120101 }));
  const events = [
    [1, 7, 100], [1, 7, 100], [1, 7, 120100], [1, 8, 100], [1, 8, 100, 'gift'],
    [1, 7, 99], [1, 0, 120101], [2, 7, 100], [2, 7, 100], [2, 7, 120101], [4, 7, 100]
  ].map(([sessionId, eventId, atMs, kind = 'chat']) => ({ sessionId, eventId, atMs, kind }));
  for (const input of [events, events.slice().reverse()]) {
    const { sessions: [a, b, c], totals } = summarize(spans, input);
    assert.equal(explain(a).reason, '本场输入 7 行，格式无效 1 行、场外 1 行。剩余 5 行有效记录因 2 组编号冲突全部排除，计入 0 次');
    assert.deepEqual(a.minutes.map(m => m.conflicts), [4, 0, 1]);
    assert.equal(explain(b), null);
    assert.equal(b.windowPeak.count, 1);
    assert.equal(explain(c).reason, '本场没有输入行，计入 0 次');
    assert.equal(totals.durationMs, 360003);
    assert.equal(totals.perMinute, 60000 / 360003);
    assert.deepEqual([totals.count, totals.duplicates, totals.conflicts, totals.invalid, totals.outside, totals.unassigned],
      [1, 1, 5, 1, 2, 1]);
  }
});

test('穷举四行的 4096 种排列，独立按同行号两两比较判定整组冲突', () => {
  const choices = [[0, 0], [1, -1], [1, 60001], [1, 0], [1, 0, 'gift'], [1, 60000], [2, 1], [2, 59999]];
  for (let code = 0; code < choices.length ** 4; code++) {
    const rows = Array.from({ length: 4 }, (_, i) => choices[(code >> (3 * i)) & 7]);
    const valid = rows.filter(([id, t]) => id > 0 && t >= 0 && t < 60001);
    const conflicts = valid.filter(([id, t, kind]) =>
      valid.some(([n, time, type]) => n === id && (time !== t || type !== kind)));
    const ids = group => new Set(group.map(row => row[0])).size;
    const counted = ids(valid) - ids(conflicts);
    const s = single(60001, rows);
    const result = explain(s);
    assert.equal(s.stats.count, counted);
    assert.equal(s.stats.duplicates, valid.length - conflicts.length - counted);
    if (counted) {
      assert.equal(result, null);
      assert.ok(s.windowPeak.count > 0);
      continue;
    }
    assert.equal(result.label, '无峰值');
    assert.equal(Boolean(result.allConflicts), valid.length !== 0);
    const invalid = rows.filter(([id]) => !id).length;
    const outside = rows.length - valid.length - invalid;
    const number = re => Number(result.reason.match(re)?.[1] || 0);
    assert.equal(number(/格式无效 (\d+) 行/), invalid);
    assert.equal(number(/场外 (\d+) 行/), outside);
    assert.equal(number(/(\d+) 行有效记录/), conflicts.length);
    assert.equal(number(/(\d+) 组编号冲突/), ids(conflicts));
  }
});

test('缺字段、假零、非整数、冲突组过多和远端分钟分项矛盾时不给结论', () => {
  const fixture = () => single(720001, [[1, 0], [1, 720000], [2, 720001]]);
  for (const edit of [
    s => { delete s.windowPeak; }, s => { s.windowPeak = false; }, s => { s.windowAudit = []; },
    s => { s.peak = { index: 0, count: 1 }; }, s => { s.stats.durationMs = 59999; },
    s => { s.stats.count = 1; }, s => { s.stats.kinds.sc = 1; }, s => { s.stats.duplicates = 1; },
    s => { s.stats.conflicts--; }, s => { s.stats.rows++; }, s => { delete s.stats.invalid; },
    s => { s.stats.invalid = -1; s.stats.outside++; }, s => { s.stats.rows = '3'; },
    s => { s.stats.invalid = 0.5; s.stats.outside = 0.5; }, s => { s.stats.conflictGroups = 0; },
    s => { s.stats.conflictGroups = 2; }, s => { s.stats.conflictGroups = 0.5; },
    s => { s.minutes.pop(); }, s => { s.minutes[12].endMs++; }, s => { s.minutes[12].count++; },
    s => { s.minutes[12].duplicates++; }, s => { s.minutes[12].conflicts--; },
    s => { s.minutes[12].conflicts = s.minutes[12].raw = 0; }
  ]) {
    const s = fixture();
    edit(s);
    assert.equal(explain(s), null);
  }
  const old = fixture();
  delete old.windowAudit;
  assert.equal(explain(old).allConflicts, true);
  assert.equal(explain(null), null);
});

test('48 小时冻结汇总最多读取每段一次，不访问场次号、事件、附注或开场档位', () => {
  const ms = LIMITS.perSession * minute;
  const s = single(ms, [[932801, 0], [932801, ms - 1]]);
  for (const key of ['id', 'events', 'note', 'openings']) {
    Object.defineProperty(s, key, { get() { assert.fail('不得读取 ' + key); } });
  }
  let reads = 0;
  s.minutes.forEach((b, i) => {
    Object.freeze(b);
    Object.defineProperty(s.minutes, i, { get() { reads++; return b; } });
  });
  [s.stats.kinds, s.stats, s.minutes, s].forEach(Object.freeze);
  const result = explain(s);
  assert.equal(reads, LIMITS.perSession);
  assert.deepEqual(result, {
    label: '无峰值', reason: '本场 2 行有效记录因 1 组编号冲突全部排除，计入 0 次', allConflicts: true
  });
});
