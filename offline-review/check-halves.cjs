'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize, OPENING_MINUTES, LIMITS } = require('./stats.js');
const makeReviewSample = require('./sample.js');
const buildFixedOpenings = require('./fixed-opening.js');
const buildOpeningHalves = require('./opening-halves.js');
const minute = 60000;
const span = (id, duration = 10 * minute, startMs = 0) => ({ id, startMs, endMs: startMs + duration });
const row = (sessionId, eventId, atMs, kind = 'chat') => ({ sessionId, eventId, atMs, kind });
const fixed = sessions => buildFixedOpenings(sessions, OPENING_MINUTES);
function compare(spans, events) {
  const { sessions } = summarize(spans, events);
  return buildOpeningHalves(sessions, fixed(sessions));
}

let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('相同累计按钮可对应不同变化，重放使原始行与实际计入方向相反', () => {
  for (const [last, directions] of [
    [[10, 10, 10], [0, 3, 0]], [[30, 0, 0], [1, 0, 2]],
    [[31, 0, 0], [1, 0, 2]], [[11, 10, 10], [1, 2, 0]]
  ]) {
    const spans = [span(1), span(2), span(3)];
    const events = [];
    last.forEach((n, i) => {
      for (let k = 0; k < 10 + n; k++) events.push(row(i + 1, k + 1, k < 10 ? 0 : 300000));
    });
    const repeats = events.length === 61 ? 20 : 0;
    for (let i = 0; i < repeats; i++) events.push({ ...events[0] });
    const result = compare(spans, events);
    assert.deepEqual(result.first, { raw: 30 + repeats, count: 30, duplicates: repeats, conflicts: 0, durationMs: 900000 });
    assert.equal(result.second.count, last.reduce((a, b) => a + b));
    assert.equal(result.second.durationMs, result.first.durationMs);
    assert.deepEqual(result.rows.map(r => r.second.count), last);
    assert.deepEqual([result.increased, result.unchanged, result.decreased], directions);
  }
});

test('内置两场前后合计 117 次，排除分项按实际时刻归段', () => {
  const { spans, events } = makeReviewSample();
  const result = compare(spans, events);
  assert.deepEqual(result.first, { raw: 57, count: 38, duplicates: 18, conflicts: 1, durationMs: 600000 });
  assert.deepEqual(result.second, { raw: 80, count: 79, duplicates: 0, conflicts: 1, durationMs: 600000 });
  assert.deepEqual(result.rows.map(r => [r.index, r.first.count, r.second.count]), [[0, 30, 55], [1, 8, 24]]);
  assert.deepEqual(result.rows[0].second.peak, { minute: 9, count: 18, ties: 1 });
  assert.equal(result.increased, 2);
});

test('跨年错位开场，时长差一毫秒不补齐，第六分钟首毫秒归后半，十分钟终点不计', () => {
  const start = Date.UTC(2026, 11, 31, 15, 54, 59, 999);
  const spans = [599999, 600000, 600001].map((ms, i) => span(i + 1, ms, start));
  const events = [0, 299999, 300000, 599999, 600000].map((t, i) => row(3, i + 1, start + t));
  events.push(row(1, 1, start), row(2, 1, start + 600000));
  const result = compare(spans, events);
  assert.deepEqual(result.rows.map(r => r.index), [1, 2]);
  assert.equal(result.unchanged, 2);
  assert.deepEqual(result.first, result.second);
  assert.deepEqual(result.first, { raw: 2, count: 2, duplicates: 0, conflicts: 0, durationMs: 600000 });
  assert.deepEqual(result.rows[1].first.peak, { minute: 1, count: 1, ties: 2 });
  assert.deepEqual(result.rows[1].second.peak, { minute: 6, count: 1, ties: 2 });
});

test('跨半段与第十一分钟冲突追溯，同号跨场独立，组内重放归冲突，排除无效和无归属行', () => {
  const spans = [span(2), span(1, 600001)];
  const events = [
    row(1, 1, 299999), row(1, 1, 299999), row(1, 1, 300000),
    row(1, 2, 1), row(1, 2, 600000), row(1, 3, 300000, 'sc'), row(1, 3, 300000, 'gift'),
    row(2, 1, 300000), row(2, 1, 300000), row(2, 1, 600000),
    row(2, 1, 1, 'invalid'), row(2, 0, 1), row(3, 1, 0), null
  ];
  const r = compare(spans, events);
  assert.deepEqual(r.first, { raw: 3, count: 0, duplicates: 0, conflicts: 3, durationMs: 600000 });
  assert.deepEqual(r.second, { raw: 5, count: 1, duplicates: 1, conflicts: 3, durationMs: 600000 });
  assert.equal(r.rows[0].first.peak, null);
  assert.equal(r.rows[0].second.peak, null);
  assert.equal(r.rows[1].second.peak.minute, 6);
  assert.deepEqual([r.increased, r.unchanged, r.decreased], [1, 1, 0]);
  assert.deepEqual(compare([...spans].reverse(), [...events].reverse()), r);
});

test('无完整场没有分母，完整空场与全冲突场各保留两段观察期', () => {
  for (const spans of [[], [span(1, 599999)]]) {
    const r = compare(spans, []);
    assert.equal(r.rows.length, 0);
    assert.equal(r.first.durationMs + r.second.durationMs, 0);
    assert.equal(r.increased + r.unchanged + r.decreased, 0);
  }
  const r = compare([span(1), span(2)], [row(1, 1, 0), row(1, 1, 300000)]);
  assert.equal(r.unchanged, 2);
  for (const key of ['first', 'second']) {
    assert.deepEqual(r[key], { raw: 1, count: 0, duplicates: 0, conflicts: 1, durationMs: 600000 });
    assert.equal(r.rows[0][key].raw, 1);
    assert.equal(r.rows[1][key].raw, 0);
    assert.ok(r.rows.every(line => !line[key].peak && line[key].durationMs === 300000));
  }
});

test('跨界连续峰值保留，分半只比各自的校正后固定分钟，排除重放尖峰', () => {
  const spans = [span(1)];
  const events = [0, 299999, 299999, 300000, 300000, 300000, 480000, 480000, 480000]
    .map((t, i) => row(1, i + 1, t));
  for (let i = 0; i < 25; i++) events.push({ ...events[0] });
  const { sessions } = summarize(spans, events);
  const { rows } = buildOpeningHalves(sessions, fixed(sessions));
  assert.equal(sessions[0].rawPeak.count, 26);
  assert.equal(sessions[0].windowPeak.count, 5);
  assert.deepEqual(rows[0].first.peak, { minute: 5, count: 2, ties: 1 });
  assert.deepEqual(rows[0].second.peak, { minute: 6, count: 3, ties: 2 });
});

test('两个显示均值相同仍按整数次数判断增减', () => {
  const spans = Array.from({ length: 32 }, (_, i) => span(i + 1));
  for (const extra of [0, 300000]) {
    const result = compare(spans, [row(1, 1, 0), row(1, 2, 300000), row(1, 3, extra)]);
    assert.equal(result.unchanged, 31);
    assert.equal(result.increased, Number(extra > 0));
    assert.equal(result.decreased, Number(extra === 0));
    assert.equal(result.first.durationMs, 160 * minute);
    assert.equal(result.second.durationMs, 160 * minute);
  }
});

test('分项、时间、累计档位或固定分母不符时拒绝推算，十分钟外的原因也要守恒', () => {
  const { spans, events } = makeReviewSample();
  const changes = [
    (s, g) => { g.size--; },
    (s, g) => { g.minutes = 5; },
    (s, g) => { g.totals[5].durationMs--; },
    (s, g) => { g.totals[10].count++; },
    s => { s.minutes[5].startMs++; },
    s => { s.minutes[9].endMs--; },
    s => { s.minutes[1].duplicates = -1; s.minutes[1].conflicts = 19; },
    s => { s.minutes[1].duplicates -= 0.5; s.minutes[1].conflicts += 0.5; },
    s => { delete s.minutes[4].conflicts; },
    s => { s.minutes[1].duplicates--; s.minutes[1].conflicts++; },
    s => { s.minutes[10].duplicates++; },
    s => { s.stats.count++; },
    s => { s.minutes.pop(); },
    s => { s.openings[5].count--; },
    s => { delete s.openings[10]; }
  ];
  for (const change of changes) {
    const { sessions } = summarize(spans, events);
    const group = fixed(sessions);
    change(sessions[0], group);
    assert.equal(buildOpeningHalves(sessions, group), null);
  }
});

test('整场各分项守恒也不能将重放挪到零计入的分钟', () => {
  const { sessions } = summarize([span(1, 600001)], [
    row(1, 1, 0), row(1, 1, 600000), row(1, 2, 300000), row(1, 2, 300000)
  ]);
  const group = fixed(sessions);
  assert.equal(buildOpeningHalves(sessions, group).first.conflicts, 1);
  const m = sessions[0].minutes;
  m[0].duplicates++;
  m[0].conflicts--;
  m[5].duplicates--;
  m[5].conflicts++;
  assert.equal(buildOpeningHalves(sessions, group), null);
});

test('冻结输入可复算，输出仅含汇总数、固定峰与表格下标，无事件编号及附加内容', () => {
  const spans = [span(928001, 600000, 840000000)];
  const e = row(928001, 987654, 840000001);
  const { sessions } = summarize(spans, [e, { ...e, extra: '合成附加内容' }]);
  function freeze(value) {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  }
  const group = fixed(sessions);
  freeze(sessions);
  freeze(group);
  const result = buildOpeningHalves(sessions, group);
  const keys = ['conflicts', 'count', 'duplicates', 'durationMs', 'raw'];
  assert.deepEqual(Object.keys(result).sort(), ['decreased', 'first', 'increased', 'rows', 'second', 'unchanged']);
  assert.deepEqual(Object.keys(result.rows[0]).sort(), ['first', 'index', 'second']);
  for (const key of ['first', 'second']) {
    assert.deepEqual(Object.keys(result[key]).sort(), keys);
    assert.deepEqual(Object.keys(result.rows[0][key]).sort(), [...keys, 'peak'].sort());
  }
  assert.deepEqual(Object.keys(result.rows[0].first.peak).sort(), ['count', 'minute', 'ties']);
  assert.doesNotMatch(JSON.stringify(result), /928001|987654|84000000|合成附加内容/);
  result.rows[0].first.peak.count++;
  result.first.raw++;
  const again = buildOpeningHalves(sessions, group);
  assert.equal(again.rows[0].first.peak.count, 1);
  assert.equal(again.first.raw, 1);
});

// 独立参照只看合成输入，不读聚合器的分钟表、开场档位或排除分项。
function reference(s, events, offset) {
  const valid = events.filter(e => e.sessionId === s.id && e.atMs >= s.startMs && e.atMs < s.endMs);
  const start = s.startMs + offset * minute;
  const minutes = [0, 0, 0, 0, 0];
  let raw = 0;
  let duplicates = 0;
  let conflicts = 0;
  valid.forEach((e, i) => {
    if (e.atMs < start || e.atMs >= start + 300000) return;
    raw++;
    if (valid.some(other => other.eventId === e.eventId && (other.atMs !== e.atMs || other.kind !== e.kind))) {
      conflicts++;
    } else if (valid.slice(0, i).some(other => other.eventId === e.eventId)) {
      duplicates++;
    } else {
      minutes[Math.floor((e.atMs - start) / minute)]++;
    }
  });
  const best = Math.max(...minutes);
  const peak = best ? {
    minute: offset + minutes.indexOf(best) + 1, count: best, ties: minutes.filter(n => n === best).length
  } : null;
  return { raw, duplicates, conflicts, count: minutes.reduce((a, b) => a + b), durationMs: 300000, peak };
}

test('64 轮固定种子逐行校正、独立计峰和分母比对，输入倒序不改变结果', () => {
  let seed = 7;
  const random = n => {
    seed = Math.imul(seed, 1664525) + 1013904223 >>> 0;
    return Math.floor(seed / 4294967296 * n);
  };
  for (let round = 0; round < 64; round++) {
    const spans = [599999, 600000, 660000, 600001].map((ms, i) => span(i + 1, ms, 1000 + random(500)));
    const events = [];
    for (const s of spans) {
      for (let i = 0; i < 32; i++) {
        const t = [-1, 0, 299999, 300000, 599999, 600000, 660000, random(660000)][random(8)];
        const e = row(s.id, 1 + random(40), s.startMs + t, ['chat', 'gift', 'sc'][random(3)]);
        events.push(e);
        if (!random(3)) events.push({ ...e });
      }
    }
    const expected = [];
    const ordered = [...spans].sort((a, b) => a.startMs - b.startMs || a.id - b.id);
    ordered.forEach((s, index) => {
      if (s.endMs - s.startMs >= 600000) {
        expected.push({ index, first: reference(s, events, 0), second: reference(s, events, 5) });
      }
    });
    const r = compare(spans, events);
    assert.deepEqual(r.rows, expected);
    const signs = expected.map(e => Math.sign(e.second.count - e.first.count));
    assert.deepEqual([r.increased, r.unchanged, r.decreased], [1, 0, -1].map(n => signs.filter(v => v === n).length));
    for (const side of ['first', 'second']) {
      for (const k of ['durationMs', 'raw', 'count', 'duplicates', 'conflicts']) {
        assert.equal(r[side][k], expected.reduce((sum, e) => sum + e[side][k], 0));
      }
    }
    assert.deepEqual(compare(spans.reverse(), events.reverse()), r);
  }
});

test('容量上限下仅保留每场两个半段，档外冲突不计入后半段', () => {
  const spans = Array.from({ length: LIMITS.sessions }, (_, i) => span(i + 1, LIMITS.minutes / LIMITS.sessions * minute));
  const events = [];
  for (let i = 0; i < LIMITS.events / 4; i++) {
    const id = 1 + i % spans.length;
    const e = row(id, 2 * i + 1, Math.floor(i / spans.length) % 2 ? 300000 : 0);
    events.push(e, { ...e }, row(id, 2 * i + 2, 299999), row(id, 2 * i + 2, 600000));
  }
  const start = performance.now();
  const { sessions } = summarize(spans, events);
  const group = fixed(sessions);
  const split = performance.now();
  const result = buildOpeningHalves(sessions, group);
  const end = performance.now();
  assert.equal(result.rows.length, 32);
  assert.equal(result.first.count + result.second.count, 12500);
  assert.equal(result.first.duplicates + result.second.duplicates, 12500);
  assert.equal(result.first.conflicts, 12500);
  assert.equal(result.second.conflicts, 0);
  assert.equal(result.first.durationMs, 160 * minute);
  assert.equal(result.second.durationMs, 160 * minute);
  console.log('容量 32 场、50000 行、10080 段，原聚合及固定 ' + (split - start).toFixed(2)
    + ' ms，前后五分钟 ' + (end - split).toFixed(3) + ' ms');
});
