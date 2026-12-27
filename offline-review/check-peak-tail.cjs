'use strict';

const assert = require('node:assert/strict');
const { summarize } = require('./stats.js');
const compare = require('./peak-comparison.js');
const describe = require('./peak-tail.js');
const minute = 60000;
let passed = 0;
function test(name, run) {
  run();
  console.log('通过', ++passed, name);
}

function single(duration, lines, startMs = 0) {
  const spans = [{ id: 1, startMs, endMs: startMs + duration }];
  const events = lines.map(([eventId, offset, kind = 'chat']) => ({
    sessionId: 1, eventId, atMs: startMs + offset, kind
  }));
  return summarize(spans, events).sessions[0];
}

function note(s) {
  const comparison = compare(s);
  assert.ok(comparison);
  return describe(s, comparison);
}

test('末段从 1 毫秒到完整分钟逐毫秒核对，段末行不参与同号校正', () => {
  const start = Date.UTC(2026, 11, 31, 15, 59);
  for (let ms = 1; ms <= minute; ms++) {
    const end = minute + ms;
    const s = single(end, [[1, end - 1], [1, end], [1, end - 1]], start);
    const text = note(s);
    assert.equal(s.stats.outside, 1);
    assert.equal(s.stats.duplicates, 1);
    if (ms === minute) assert.equal(text, '');
    else {
      assert.ok(text.startsWith('第 2 段仅 ' + ms / 1000 + ' 秒。'));
      assert.match(text, /校正前 2 行（最高）.*校正后 1 次（最高）.*1 个完整固定段，校正后无峰值/);
    }
  }
});

test('时长不足、完整段全零、空场、全冲突和尾段未达峰分别处理', () => {
  assert.equal(note(single(1, [])), '');
  assert.match(note(single(1, [[1, 0]])), /第 1 段仅 0\.001 秒.*本场没有完整固定段/);
  const conflict = single(1, [[1, 0], [1, 0, 'sc']]);
  assert.equal(conflict.peak, null);
  assert.match(note(conflict), /校正前 2 行（最高），校正后 0 次。本场没有完整固定段/);
  assert.match(note(single(60001, [[1, 60000]])), /1 个完整固定段，校正后无峰值/);
  assert.equal(note(single(60001, [[1, 0], [2, 1], [3, 60000]])), '');
});

test('完整段继续按整场校正，截断后再去重会把冲突行错当成完整段峰值', () => {
  const rows = [[1, 0], [1, 0], [1, 120000], [2, 120000], [2, 120000]];
  const s = single(120001, rows.slice().reverse());
  assert.equal(s.stats.conflicts, 3);
  assert.equal(s.stats.duplicates, 1);
  assert.match(note(s), /校正后 1 次（最高）。只看 2 个完整固定段，校正后无峰值/);
  assert.equal(single(120000, rows).peak.count, 1);
  assert.equal(note(s), note(single(120001, rows)));
});

test('同一首峰和尾段总量，完整段可能独占也可能并列，不能直接沿用整场峰值', () => {
  const lines = Array.from({ length: 4 }, (_, i) => [20 + i, 240000]);
  function distribution(counts) {
    const prefix = counts.flatMap((n, m) => Array.from({ length: n }, (_, j) => [1 + m * 4 + j, m * minute]));
    return single(240001, [...prefix, ...lines]);
  }
  const a = distribution([1, 3, 1, 1]);
  const b = distribution([1, 2, 1, 2]);
  assert.deepEqual(a.peak, b.peak);
  assert.equal(a.stats.count, b.stats.count);
  assert.match(note(a), /校正后峰值 3 次（第 2 段）/);
  assert.match(note(b), /校正后峰值 2 次（2 段并列，最早第 2 段）/);
});

test('四段输入穷举重放和冲突，用事先给定的行数与计入次数独立核对所有峰值关系', () => {
  // 各段独立，多一行可能是重放，也可能两行同号异类都不计入。
  const variants = [
    [[], 0], [[1], 1], [[1, 1], 1], [[1, -1], 0], [[1, 2], 2],
    [[1, 1, 1], 1], [[1, 2, 2], 2], [[1, 2, 3], 3]
  ];
  function rank(values) {
    const top = Math.max(...values);
    if (!top || values[3] < top) return '';
    return values.indexOf(top) === 3 ? '（最高）' : '（并列最高）';
  }
  for (let code = 0; code < variants.length ** 4; code++) {
    const parts = Array.from({ length: 4 }, (_, i) => variants[Math.floor(code / (variants.length ** i)) % variants.length]);
    const raw = parts.map(([rows]) => rows.length);
    const net = parts.map(([, count]) => count);
    const lines = parts.flatMap(([rows], i) => rows.map(n => [
      i * 10 + Math.abs(n), i * minute, n > 0 ? 'chat' : 'gift'
    ]));
    const text = note(single(180001, lines));
    if (!rank(raw) && !rank(net)) {
      assert.equal(text, '');
      continue;
    }
    assert.ok(text.includes('校正前 ' + raw[3] + ' 行' + rank(raw) + '，校正后 ' + net[3] + ' 次' + rank(net) + '。'));
    const full = net.slice(0, 3);
    const highest = Math.max(...full);
    if (!highest) {
      assert.match(text, /3 个完整固定段，校正后无峰值。$/);
      continue;
    }
    const match = text.match(/3 个完整固定段，校正后峰值 (\d+) 次（(?:(\d+) 段并列，最早)?第 (\d+) 段）。$/);
    assert.ok(match);
    assert.deepEqual([+match[1], +(match[2] || 1), +match[3]],
      [highest, full.filter(n => n === highest).length, full.indexOf(highest) + 1]);
  }
});

test('核对失败不解释峰值，能重建的校正前峰使用重建结果', () => {
  for (const edit of [
    s => { s.minutes[1].startMs--; }, s => { s.minutes[1].endMs++; },
    s => { s.peak.ties++; }, s => { s.stats.count--; }, s => { s.minutes.pop(); }
  ]) {
    const s = single(60001, [[1, 60000]]);
    edit(s);
    assert.equal(describe(s, compare(s)), null);
  }
  const s = single(60001, [[1, 60000]]);
  s.rawPeak.count = 9;
  assert.match(note(s), /校正前 1 行（最高）/);
  assert.equal(s.rawPeak.count, 9);
});

test('单场上限只在短尾段独占计入峰值时读取完整段，冻结输入无需附注或事件', () => {
  const duration = 2880 * minute - 1;
  for (const tied of [false, true]) {
    const rows = [[1, 0], [2, 0], [3, duration - 1], [4, duration - 1]];
    if (!tied) rows.push([5, duration - 1]);
    const s = single(duration, rows, Date.UTC(2100, 0, 1) - duration);
    const comparison = compare(s);
    let reads = 0;
    const minutes = s.minutes.map((b, i) => Object.freeze({
      startMs: b.startMs, endMs: b.endMs, raw: b.raw,
      get count() { if (i < 2879) reads++; return b.count; }
    }));
    const input = Object.freeze({
      minutes: Object.freeze(minutes), peak: Object.freeze(s.peak),
      get id() { assert.fail('不读场号'); }, get events() { assert.fail('不读事件'); },
      get note() { assert.fail('不读附注'); }
    });
    const text = describe(input, Object.freeze(comparison));
    assert.match(text, /第 2880 段仅 59\.999 秒.*2879 个完整固定段，校正后峰值 2 次（第 1 段）/);
    assert.equal(reads, tied ? 0 : 2879);
  }
});
