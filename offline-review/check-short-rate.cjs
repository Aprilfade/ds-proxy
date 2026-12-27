'use strict';

const assert = require('node:assert/strict');
const { summarize, LIMITS } = require('./stats.js');
const describe = require('./short-rate.js');
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

function sample(lengths, rows = [], startMs = 0) {
  const spans = lengths.map((ms, i) => ({ id: i + 1, startMs, endMs: startMs + ms }));
  const events = rows.map(([sessionId, eventId, offset, kind = 'chat']) =>
    ({ sessionId, eventId, atMs: startMs + offset, kind }));
  return summarize(spans, events);
}

test('从 1 到 60001 毫秒逐一核对末毫秒重放与终点排除，满一分钟即停止短场说明', () => {
  const start = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  for (let ms = 1; ms <= 60001; ms++) {
    const { sessions, totals } = sample([ms], [[1, 1, ms - 1], [1, 1, ms - 1], [1, 1, ms, 'sc']], start);
    const info = describe(sessions, totals);
    assert.equal(totals.count, 1);
    assert.equal(totals.duplicates, 1);
    assert.equal(totals.outside, 1);
    assert.equal(totals.perMinute, 60000 / ms);
    if (ms < 60000) {
      const decimal = String(ms).padStart(4, '0');
      const seconds = decimal.slice(0, -3) + ('.' + decimal.slice(-3)).replace(/0+$/, '').replace(/\.$/, '');
      assert.equal(info.notes.get(sessions[0]), '本场观察 ' + seconds + ' 秒，计入 1 次。每分钟均值按实长折算。');
      assert.equal(sessions[0].windowPeak, null);
    } else {
      assert.equal(info.notes.size, 0);
      assert.equal(info.overview, '');
      assert.equal(sessions[0].windowPeak.count, 1);
    }
  }
});

test('空场、全冲突和仅有场外行仍计分母，长场尾段不进入短场小计', () => {
  const { sessions, totals } = sample([1, 29999, 30000, 60001], [
    [2, 1, 1], [2, 1, 1], [2, 1, 29998], [3, 1, 30000], [4, 1, 60000], [4, 1, 60000]
  ]);
  const { notes, overview } = describe(sessions, totals);
  assert.match(overview, /其中 3 场不足 60 秒，共观察 60 秒，计入 0 次/);
  assert.equal(notes.size, 3);
  for (const s of sessions.slice(0, 3)) assert.match(notes.get(s), /计入 0 次/);
  assert.equal(notes.has(sessions[3]), false);
  assert.equal(totals.perMinute, 60000 / 120001);
  assert.deepEqual([totals.duplicates, totals.conflicts, totals.outside], [1, 3, 1]);
  assert.equal(sessions[3].peak.index, 1);
});

test('穷举三场同刻的观察时长与计入数，保留跨场同号，短场不按总时长判定', () => {
  const lengths = [1, 1000, 59999, 60000, 60001, 120001];
  for (const a of lengths) for (const b of lengths) for (const c of lengths) {
    for (let mask = 0; mask < 8; mask++) {
      const durations = [a, b, c];
      const rows = [];
      let n = 0;
      let count = 0;
      let ms = 0;
      durations.forEach((duration, i) => {
        const keep = (mask >> i) & 1;
        if (keep) rows.push([i + 1, 1, 0], [i + 1, 1, 0]);
        if (duration >= 60000) return;
        n++;
        count += keep;
        ms += duration;
      });
      const { sessions, totals } = sample(durations, rows, Date.UTC(2100, 0, 1) - Math.max(a, b, c));
      const result = describe(sessions.reverse(), totals);
      assert.equal(result.notes.size, n);
      if (!n) assert.equal(result.overview, '');
      else {
        assert.ok(result.overview.startsWith(n === 3 ? '3 场均' : '其中 ' + n + ' 场'));
        assert.ok(result.overview.includes('共观察 ' + ms / 1000 + ' 秒，计入 ' + count + ' 次'));
      }
      for (const s of sessions) assert.equal(result.notes.has(s), durations[s.id - 1] < 60000);
    }
  }
});

test('局部错误不生成部分小计，合计矛盾不覆盖可信的单场，零场无提示', () => {
  for (const change of [
    s => { s.stats.durationMs++; }, s => { s.stats.count++; }, s => { s.stats.raw++; },
    s => { s.stats.duplicates = -1; s.stats.conflicts = 1; }, s => { s.stats.kinds.chat = '1'; },
    s => { s.stats.kinds.gift = 0.5; s.stats.kinds.chat = 0.5; }, s => { delete s.stats.kinds; },
    s => { s.endMs = Infinity; }, s => { s.startMs = -1; }, s => { s.stats = null; }
  ]) {
    const { sessions, totals } = sample([1, 59999, 60000], [[1, 1, 0]]);
    change(sessions[0]);
    const result = describe(sessions, totals);
    assert.equal(result.overview, null);
    assert.equal(result.notes.has(sessions[0]), false);
    assert.match(result.notes.get(sessions[1]), /59\.999 秒，计入 0 次/);
  }
  const { sessions, totals } = sample([60000, 30000]);
  for (const t of [null, { ...totals, count: 1 }, { ...totals, durationMs: 1 }]) {
    const result = describe(sessions, t);
    assert.equal(result.overview, null);
    assert.equal(result.notes.size, 1);
  }
  assert.equal(describe([], sample([]).totals).overview, '');
});

test('不可能的重复或冲突组、行数不守恒、合计分项错位时不发布短场小计', () => {
  for (const edit of [
    t => { t.duplicates = 2; t.conflicts = 0; t.conflictGroups = 0; },
    t => { t.conflictGroups = 0; }, t => { t.conflictGroups = 2; },
    t => { t.rows = 0; }, t => { t.outside = 1; }
  ]) {
    const { sessions, totals } = sample([30000, 30000], [[1, 1, 0], [1, 1, 1]]);
    edit(sessions[0].stats);
    edit(totals);
    const result = describe(sessions, totals);
    assert.equal(result.overview, null);
    assert.equal(result.notes.has(sessions[0]), false);
    assert.equal(result.notes.has(sessions[1]), true);
  }
  const { sessions, totals } = sample([30000, 30000], [[1, 1, 0], [1, 1, 1], [3, 1, 1]]);
  assert.match(describe(sessions, totals).overview, /共观察 60 秒，计入 0 次/);
  for (const field of ['rows', 'conflicts', 'duplicates', 'conflictGroups', 'unassigned', 'raw', 'invalid', 'outside']) {
    const result = describe(sessions, { ...totals, [field]: totals[field] + 1 });
    assert.equal(result.overview, null);
    assert.equal(result.notes.size, 2);
  }
});

test('冻结上限场数，仅取汇总字段，忽略场次号、事件、分钟、峰值与附注', () => {
  const { sessions, totals } = sample(Array(LIMITS.sessions).fill(59999));
  for (const s of sessions) {
    for (const name of ['id', 'minutes', 'events', 'note', 'peak', 'windowPeak']) {
      Object.defineProperty(s, name, { get() { assert.fail('不访问 ' + name); } });
    }
    [s.stats.kinds, s.stats, s].forEach(Object.freeze);
  }
  const result = describe(Object.freeze(sessions), Object.freeze(totals));
  assert.equal(result.notes.size, 32);
  assert.match(result.overview, /32 场均不足 60 秒，共观察 1919\.968 秒，计入 0 次/);
});
