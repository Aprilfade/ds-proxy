'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize } = require('./stats.js');

const width = 60000;
const session = (startMs, endMs, id = 1) => ({ id, startMs, endMs });
const event = (atMs, eventId, sessionId = 1, kind = 'chat') => ({ atMs, eventId, sessionId, kind });
const rows = times => times.map((t, i) => event(t, i + 1));
const run = (times, endMs = 180000, startMs = 0) =>
  summarize([session(startMs, endMs)], rows(times)).sessions[0];
let passed = 0;
function test(title, check) {
  check();
  console.log('通过', ++passed, title);
}

function splitTimes(a, b) {
  return [a, b, 160000].flatMap((t, i) => Array(i === 2 ? 8 : 6).fill(t));
}

test('原反例，固定分布完全相同的两场，连续峰值分别为 12 和 8', () => {
  const a = run(splitTimes(59000, 61000));
  const b = run(splitTimes(0, 60000));
  assert.deepEqual(a.minutes, b.minutes);
  assert.equal(a.peak.count, 8);
  assert.deepEqual(a.windowPeak, {
    startMs: 1001, endMs: 61001, count: 12, parts: [{ index: 0, count: 6 }, { index: 1, count: 6 }]
  });
  assert.equal(b.windowPeak.count, 8);
  assert.equal(b.windowPeak.startMs, 100001);
});

test('毫秒左闭右开，同毫秒异号全部保留，相隔恰好 60 秒不能同窗', () => {
  const a = run([0, 0, 59999, 60000, 120000], 120000);
  assert.deepEqual(a.windowPeak, {
    startMs: 0, endMs: 60000, count: 3, parts: [{ index: 0, count: 3 }]
  });
  assert.equal(a.stats.outside, 1);
  assert.equal(run([0, 60000]).windowPeak.count, 1);
  assert.equal(run([1, 60000]).windowPeak.count, 2);
  assert.equal(run([0, 60001]).windowPeak.count, 1);
});

test('不足整窗不外推，空场无峰值，恰满 60 秒时唯一可行窗', () => {
  const short = run([1, 10], 59999);
  assert.equal(short.windowPeak, null);
  assert.equal(short.peak.count, 2);
  assert.equal(run([]).windowPeak, null);
  assert.equal(run([0, 59999], 60000).windowPeak.count, 2);
});

test('错位开场、尾段与并列最早起点，结束时刻不计入', () => {
  const a = run([43, 44, 120044, 120045, 120046], 120046, 43);
  assert.equal(a.windowPeak.startMs, 43);
  const b = run([43, 120044, 120045, 120046], 120046, 43);
  assert.deepEqual(b.windowPeak, {
    startMs: 60046, endMs: 120046, count: 2, parts: [{ index: 2, count: 2 }]
  });
  assert.ok(b.windowPeak.startMs >= b.startMs && b.windowPeak.endMs <= b.endMs);
});

test('先分场，再校正重放和冲突，排除场外、无效及不可归属行，倒序不变', () => {
  const spans = [session(0, 120000), session(0, 120000, 2)];
  const input = [event(1, 1), event(1, 1), event(2, 2), event(2, 2, 1, 'sc'),
    event(3, 3), event(4, 3), event(120000, 1), event(1, 0), event(1, 1, 2),
    event(1, 2, 2, 'sc'), event(1, 3, 2, 'gift'), event(1, 3, 9), { ...event(5, 5), extra: '不留存' }];
  const a = summarize(spans, input);
  assert.deepEqual(a, summarize(spans.slice().reverse(), input.slice().reverse()));
  assert.deepEqual(a.sessions.map(s => s.windowPeak.count), [1, 3]);
  assert.equal(a.totals.conflicts, 4);
  assert.equal(a.totals.duplicates, 1);
  const isolated = summarize(spans, [event(1, 1), event(2, 1)]);
  assert.equal(isolated.sessions[0].windowPeak, null);
});

test('只输出窗口与分段汇总，拒绝泄漏明细，冻结输入可重复计算', () => {
  const events = Object.freeze([Object.freeze(event(32, 912345)), Object.freeze(event(2, 90))]);
  const spans = Object.freeze([Object.freeze(session(0, 90000))]);
  const result = summarize(spans, events);
  assert.deepEqual(summarize(spans, events), result);
  const { windowPeak } = result.sessions[0];
  assert.deepEqual(Object.keys(windowPeak).sort(), ['count', 'endMs', 'parts', 'startMs']);
  assert.deepEqual(Object.keys(windowPeak.parts[0]).sort(), ['count', 'index']);
  assert.ok(!/atMs|eventId|912345|不留存/.test(JSON.stringify(result)));
});

// 与扫描算法独立，逐毫秒试遍每一个完整窗口，再按原始分段重算贡献。
function brute(times, startMs, endMs) {
  let best = null;
  for (let start = startMs; start + width <= endMs; start++) {
    let count = 0;
    for (const t of times) if (t >= start && t < start + width) count++;
    if (count && (!best || count > best.count)) best = { startMs: start, endMs: start + width, count };
  }
  if (!best) return null;
  best.parts = [];
  for (let at = startMs, index = 0; at < endMs; at += width, index++) {
    const count = times.filter(t => t >= at && t < at + width && t >= best.startMs && t < best.endMs).length;
    if (count) best.parts.push({ index, count });
  }
  return best;
}

test('固定种子 100 场逐毫秒穷举，校验最早窗、贡献守恒和稳定性', () => {
  let seed = 986;
  function next(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * n);
  }
  for (let i = 0; i < 100; i++) {
    const begin = Date.UTC(2026, 5, 13) + next(100000);
    const end = begin + width + next(4001);
    const times = Array.from({ length: next(36) }, () => {
      const offsets = [next(4000), width - 1 + next(4000), next(end - begin), end - begin - 1];
      return begin + offsets[next(offsets.length)];
    });
    const result = run(times, end, begin);
    const p = result.windowPeak;
    assert.deepEqual(p, brute(times, begin, end));
    assert.deepEqual(p, run(times.slice().reverse(), end, begin).windowPeak);
    if (!p) continue;
    assert.ok(p.parts.length <= 2);
    assert.equal(p.parts.reduce((n, part) => n + part.count, 0), p.count);
    assert.ok(p.count >= result.peak.count && p.count <= result.stats.count);
    for (const part of p.parts) assert.ok(part.count <= result.minutes[part.index].count);
  }
});

test('大量重放造成的原始尖峰不参与校正后寻峰，五分钟逐毫秒对照', () => {
  const times = [2, 4, 60300, 84000, 90000, 119999, 120000, 120500, 121500, 141000,
    179999, 210000, 269999, 270000, 299999];
  const input = rows(times);
  for (let i = 0; i < 1000; i++) input.push(event(2, 1));
  input.push(event(130000, 99), event(130001, 99));
  const s = summarize([session(0, 300000)], input.reverse()).sessions[0];
  assert.equal(s.rawPeak.count, 1002);
  assert.equal(s.stats.duplicates, 1000);
  assert.equal(s.stats.conflicts, 2);
  assert.deepEqual(s.windowPeak, brute(times, 0, 300000));
  assert.ok(s.windowPeak.startMs >= width);
});

test('长场稀疏尾端和 50,000 行乱序上限，结果有界', () => {
  const end = 2880 * width;
  assert.equal(run([end - 1], end).windowPeak.startMs, end - width);
  const events = Array.from({ length: 50000 }, (_, i) => event((i * 7919) % 50000 + width - 25000, i + 1));
  const before = performance.now();
  const s = summarize([session(0, end)], events).sessions[0];
  const elapsed = performance.now() - before;
  assert.equal(s.windowPeak.count, 50000);
  assert.deepEqual(s.windowPeak.parts, [{ index: 0, count: 25000 }, { index: 1, count: 25000 }]);
  console.log('50,000 行 / 48 小时，含分组和窗口计算 ' + elapsed.toFixed(1) + ' ms');
});
