'use strict';

const assert = require('node:assert/strict');
const { summarize, OPENING_MINUTES, LIMITS } = require('./stats.js');
const sample = require('./sample.js');
const build = require('./opening-audit.js');
const audit = s => build(s, OPENING_MINUTES);
const minute = 60000;
const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
const span = (length = 11 * minute, id = 1) => ({ id, startMs, endMs: startMs + length });
const row = (eventId, offset, kind = 'chat', sessionId = 1) => ({ sessionId, eventId, atMs: startMs + offset, kind });
const session = (events, length) => summarize([span(length)], events).sessions[0];
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('同一整场汇总、趋势、校正行数和峰值，截断后可能不变也可能多计两次', () => {
  const times = [111, 222, 223, 300000, 300001];
  const cases = [[1, 2, 2, 3, 3], [1, 2, 3, 2, 3]].map(ids => ids.map((id, i) => row(id, times[i])));
  const [a, b] = cases.map(events => session(events));
  const { openingExcess: first, ...before } = a;
  const { openingExcess: second, ...after } = b;
  assert.deepEqual(before, after);
  assert.deepEqual(cases.map(events => session(events, 5 * minute).stats.count), [1, 3]);
  assert.equal(a.openings[5].count, 1);
  assert.deepEqual(first, { 1: 0, 5: 0, 10: 0 });
  assert.deepEqual(second, { 1: 2, 5: 2, 10: 0 });
});

test('整场相同重放只留一次，遇到后续矛盾时按号计算多计次数', () => {
  for (const n of OPENING_MINUTES) {
    const end = n * minute;
    const events = [row(1, end - 1), row(1, end - 1), row(1, end), row(1, end),
      row(2, 0), row(2, 0, 'gift'), row(2, end), row(3, 0), row(3, 0)];
    for (const d of [-1, 0, 1]) {
      const s = session(events, end + d);
      assert.deepEqual(session([...events].reverse(), end + d), s);
      assert.equal(s.openingExcess[n], d < 0 ? null : d);
      if (d >= 0) assert.equal(s.openings[n].count, 2 - d);
    }
  }
});

// 独立参照只接收已知有效的合成行。逐行对照同号记录，分别在截断前后判断。
function reference(inside, endMs) {
  const opening = inside.filter(r => r.atMs < endMs);
  const clashes = (r, rows) => rows.some(x => x.eventId === r.eventId && (x.atMs !== r.atMs || x.kind !== r.kind));
  const kept = rows => rows.filter((r, i) => !clashes(r, rows) && rows.findIndex(x => x.eventId === r.eventId) === i);
  const count = kept(inside).filter(r => r.atMs < endMs).length;
  const conflicts = opening.filter(r => clashes(r, inside)).length;
  return { duplicates: opening.length - count - conflicts, conflicts, excess: kept(opening).length - count };
}

test('穷举四行先后次序、同毫秒异类、重放与三个截止点两侧，逐行比较截断结果', () => {
  const choices = [row(1, 0), row(1, 0, 'gift'), row(1, 59999), row(1, 60000),
    row(1, 299999), row(1, 300000), row(1, 599999), row(1, 600000), row(1, 600000, 'sc')];
  for (const a of choices) for (const b of choices) for (const c of choices) for (const d of choices) {
    const events = [a, b, c, d];
    const s = session(events);
    const parts = audit(s);
    for (const n of OPENING_MINUTES) {
      const ref = reference(events, startMs + n * minute);
      assert.deepEqual(parts[n], ref);
      assert.equal(s.openingExcess[n], ref.excess);
      assert.equal(s.openings[n].raw - s.openings[n].count, ref.duplicates + ref.conflicts);
    }
  }
});

test('多组在不同档位出现或消解截断差异，无效、场外、无归属及另一场同号均不参与', () => {
  const events = [row(1, 0), row(1, 60000), row(2, 60000), row(2, 300000),
    row(3, 60001), row(3, 600000), row(4, 2), row(4, 660000), row(4, 2, 'other'),
    row(4, 500000, 'gift', 2), row(4, 599999, 'sc', 3), { ...row(4, 5), note: '合成附注' }];
  const result = summarize([span(), span(11 * minute, 2)], events);
  assert.deepEqual(result.sessions[0].openingExcess, { 1: 1, 5: 2, 10: 1 });
  assert.deepEqual(result.sessions[1].openingExcess, { 1: 0, 5: 0, 10: 0 });
  const { invalid, outside, unassigned } = result.totals;
  assert.deepEqual([invalid, outside, unassigned], [2, 1, 1]);
  assert.doesNotMatch(JSON.stringify(result), /secondMs|eventId|atMs|合成附注/);
});

test('内置首场的 19 行排除只有一个编号受后续记录影响，完整空场和未纳入档分开', () => {
  const { spans, events } = sample();
  const [a, b, c] = summarize(spans, events).sessions.map(audit);
  const empty = { duplicates: 0, conflicts: 0, excess: 0 };
  assert.deepEqual(a, {
    1: empty, 5: { duplicates: 18, conflicts: 1, excess: 1 }, 10: { duplicates: 18, conflicts: 2, excess: 0 }
  });
  assert.deepEqual(b, { 1: empty, 5: empty, 10: empty });
  assert.deepEqual(c, { 1: empty, 5: empty, 10: null });
  assert.deepEqual(audit(session([], 1)), { 1: null, 5: null, 10: null });
});

test('整场分项不平、错位、缺档和不可能的多计次数均不提供推测数据', () => {
  const events = [row(1, 0), row(1, 0), row(2, 100), row(2, 300000)];
  for (const change of [
    s => { delete s.openingExcess; }, s => { delete s.openingExcess[5]; },
    s => { s.openingExcess[1] = 0; }, s => { s.openingExcess[5] = 2; },
    s => { s.openingExcess[10] = 1; }, s => { s.openingExcess[5] = -1; },
    s => { s.openingExcess[5] = 0.5; }, s => { s.openingExcess[5] = NaN; },
    s => { s.stats.conflictGroups = 0; }, s => { s.stats.conflictGroups = 2; },
    s => { s.stats.duplicates++; }, s => { s.stats.durationMs--; },
    s => { s.minutes[10].endMs--; }, s => { delete s.minutes[10].conflicts; },
    s => { s.minutes[0].raw++; }, s => { s.minutes[0].count = 0; s.minutes[0].duplicates++; },
    s => { s.minutes.pop(); }, s => { s.openings[1].count++; },
    s => { s.openings[5].raw--; }, s => { s.openings[10] = null; }
  ]) {
    const s = session(events);
    change(s);
    assert.equal(audit(s), null);
  }
  const short = session(events, minute - 1);
  short.openingExcess[1] = 0;
  assert.equal(audit(short), null);
  assert.equal(audit(null), null);
  for (const lengths of [null, [], [0], [1, 1], [5, 1], [1, 2.5]]) {
    assert.equal(build(session(events), lengths), null);
  }
});

test('冻结汇总，不读事件、编号、附注或峰值，不保留输入引用', () => {
  const s = session([row(1, 0), row(1, 300000)]);
  function guard(obj, keys) {
    for (const key of keys) Object.defineProperty(obj, key, { get() { assert.fail('无需访问此字段'); } });
    Object.freeze(obj);
  }
  for (const b of s.minutes) guard(b, ['note']);
  for (const v of Object.values(s.openings)) guard(v, ['windowPeak']);
  for (const v of [s.minutes, s.openings, s.stats, s.openingExcess]) Object.freeze(v);
  guard(s, ['id', 'events', 'groups', 'note', 'windowPeak']);
  const result = audit(s);
  result[5].excess = 7;
  assert.equal(result[1].excess, 1);
  assert.deepEqual(audit(s)[5], { duplicates: 0, conflicts: 1, excess: 1 });
  assert.doesNotMatch(JSON.stringify(result), /startMs|endMs|eventId|kind|atMs|note|group/);
});

test('每个冲突组恰好两行时，除去跨界组后档内必须成对；有重放的长组不套用此规则', () => {
  for (const times of [[60000, 60001, 300000, 300001], [60000, 60001, 60002, 300001]]) {
    const pair = session(times.map((t, i) => row(i < 2 ? 1 : 2, t)));
    assert.ok(audit(pair));
    pair.openingExcess[5] = 1 - pair.openingExcess[5];
    assert.equal(audit(pair), null);
  }
  const many = session([row(1, 60000), row(1, 60000), row(1, 300000), row(1, 300001)]);
  assert.deepEqual(audit(many)[5], { duplicates: 0, conflicts: 2, excess: 1 });
});

test('交叠场次乱序、跨界和极短尾段，独立逐行核对每一档的三项结果', () => {
  let seed = 13;
  function pick(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * n);
  }
  const lengths = [1, 59999, 60000, 60001, 299999, 300000, 300001, 599999, 600000, 600001, 750001];
  const offsets = [0, 1, 59999, 60000, 299999, 300000, 599999, 600000, 750000];
  for (let trial = 0; trial < 110; trial++) {
    const spans = [1, 2, 3].map(id => span(lengths[(trial + id) % lengths.length], id));
    const events = [];
    for (let i = 0; i < 120; i++) {
      const t = pick(2) ? offsets[pick(offsets.length)] : pick(750001);
      const e = row(1 + pick(25), t, ['chat', 'sc', 'gift'][pick(3)], 1 + pick(3));
      events.push(e);
      if (!pick(3)) events.push({ ...e });
    }
    const { sessions } = summarize(spans, events);
    assert.deepEqual(summarize(spans.reverse(), events.reverse()).sessions, sessions);
    for (const s of sessions) {
      const inside = events.filter(r => r.sessionId === s.id && r.atMs < s.endMs);
      const result = audit(s);
      for (const n of OPENING_MINUTES) {
        const end = startMs + n * minute;
        assert.deepEqual(result[n], end > s.endMs ? null : reference(inside, end));
      }
    }
  }
});

test('32 场、50000 行、10080 段，乱序跨界冲突与重放汇总仅保留三项计数', () => {
  const spans = Array.from({ length: LIMITS.sessions }, (_, i) => span(315 * minute, i + 1));
  const events = [];
  for (let i = 0; i < LIMITS.events / 5; i++) {
    const id = 1 + i % spans.length;
    const key = 2 * Math.floor(i / spans.length) + 1;
    events.push(row(key, 600000, 'chat', id), row(key, 299999, 'chat', id), row(key, 299999, 'chat', id),
      row(key + 1, 0, 'gift', id), row(key + 1, 0, 'gift', id));
  }
  const { sessions, totals } = summarize(spans, events);
  assert.equal(sessions.reduce((n, s) => n + s.minutes.length, 0), LIMITS.minutes);
  assert.deepEqual([totals.rows, totals.count, totals.duplicates, totals.conflicts], [50000, 10000, 10000, 30000]);
  const results = sessions.map(audit);
  for (const n of OPENING_MINUTES) {
    const sum = { duplicates: 0, conflicts: 0, excess: 0 };
    for (const result of results) {
      assert.deepEqual(Object.keys(result[n]).sort(), ['conflicts', 'duplicates', 'excess']);
      for (const key of Object.keys(sum)) sum[key] += result[n][key];
    }
    assert.deepEqual(sum, { duplicates: 10000, conflicts: n === 1 ? 0 : 20000, excess: n === 1 ? 0 : 10000 });
  }
  events.push(row(1, 0));
  assert.throws(() => summarize(spans, events), RangeError);
});
