'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize, LIMITS } = require('./stats.js');
const format = require('./sparse-rate.js');
const minute = 60000;
const maximum = LIMITS.minutes * minute;
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

// 独立参照使用整数商与余数，直接比较原始分数，不用页面的浮点舍入。
function reference(count, durationMs) {
  const numerator = BigInt(count) * 60000n;
  const denominator = BigInt(durationMs);
  if (!count || numerator * 1000n >= denominator * 5n) return null;
  const scaled = numerator * 100000n;
  const q = scaled / denominator;
  const r = scaled % denominator;
  const value = q + (r * 2n >= denominator ? 1n : 0n);
  if (value === 500n) return '略低于 0.005';
  return '0.' + String(value).padStart(5, '0');
}

test('真实零、普通均值和缺失或非整数输入不进入稀疏显示', () => {
  for (const bad of [undefined, null, '1', false, -1, 0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(format(bad, maximum), null);
    assert.equal(format(1, bad), null);
  }
  for (const count of [1, 201, LIMITS.events]) assert.equal(format(count, 1), null);
  const extra = { valueOf() { assert.fail('不转换对象'); } };
  assert.equal(format(extra, maximum), null);
  assert.equal(format(1, extra), null);
});

test('从一次到全部可达的稀疏次数，逐个检查两位小数半分位前后 1 毫秒', () => {
  for (let count = 1; count <= Math.floor(LIMITS.minutes / 200); count++) {
    const cut = count * 200 * minute;
    for (const delta of [-1, 0, 1]) {
      const value = format(count, cut + delta);
      assert.equal(value, delta > 0 ? '略低于 0.005' : null);
      assert.equal(value, reference(count, cut + delta));
    }
  }
  assert.equal(format(51, maximum), null);
});

test('五位小数正好半分位、略低于上界的分界和最小可达均值', () => {
  for (const [delta, text] of [[-1, '0.00313'], [0, '0.00313'], [1, '0.00312']]) {
    assert.equal(format(1, 320 * minute + delta), text);
  }
  assert.equal(format(1, 12012012), '略低于 0.005');
  assert.equal(format(1, 12012013), '0.00499');
  assert.equal(format(1, 201 * minute), '0.00498');
  assert.equal(format(1, LIMITS.perSession * minute), '0.00035');
  assert.equal(format(1, maximum), '0.00010');
});

test('逐分钟遍历 10080 种分母与全部可能跨界的次数，核对整数参照及单调性', () => {
  let checked = 0;
  for (let count = 1; count <= 51; count++) {
    let previous = Infinity;
    for (let minutes = 1; minutes <= LIMITS.minutes; minutes++) {
      const duration = minutes * minute;
      const text = format(count, duration);
      assert.equal(text, reference(count, duration));
      checked++;
      if (text === null || text === '略低于 0.005') continue;
      const value = Number(text);
      assert.ok(value > 0 && value < 0.005 && value <= previous);
      previous = value;
    }
  }
  assert.equal(checked, 514080);
});

test('非整分时长逐级检查五位小数每一处进位附近的整数毫秒', () => {
  let checked = 0;
  for (let count = 1; count <= 50; count++) {
    for (let i = 0; i < 500; i++) {
      const edge = Math.floor(count * minute * 200000 / (2 * i + 1));
      for (let ms = edge - 1; ms <= edge + 1; ms++) {
        if (ms > maximum) continue;
        assert.equal(format(count, ms), reference(count, ms));
        checked++;
      }
    }
  }
  console.log('五位进位附近核对毫秒点', checked);
  assert.ok(checked > 35000);
});

test('32 场同刻开场，满 50000 行与 10080 段只计入一次，保留原始均值和校正结果', () => {
  const spans = Array.from({ length: LIMITS.sessions }, (_, i) => ({ id: i + 1, startMs: 0, endMs: 315 * minute }));
  const row = Object.freeze({ sessionId: 1, eventId: 1, atMs: 315 * minute - 1, kind: 'gift' });
  const events = Object.freeze(Array(LIMITS.events).fill(row));
  const { sessions, totals } = summarize(spans, events);
  assert.equal(totals.count, 1);
  assert.equal(totals.duplicates, 49999);
  assert.equal(totals.durationMs, maximum);
  assert.equal(totals.perMinute, 1 / LIMITS.minutes);
  assert.equal(format(totals.count, totals.durationMs), '0.00010');
  assert.equal(format(sessions[0].stats.count, sessions[0].stats.durationMs), '0.00317');
  assert.deepEqual(sessions[0].peak, { index: 314, count: 1, ties: 1 });
  assert.equal(sessions[0].windowPeak.count, 1);
  assert.ok(sessions.slice(1).every(s => s.stats.perMinute === 0 && !s.peak && !s.windowPeak));
});

test('只用两个数值反复格式化，结果稳定，无须重新汇总', () => {
  const durations = [12000001, 12012013, 201 * minute, 320 * minute, maximum];
  const expected = durations.map(ms => reference(1, ms));
  function batch() {
    for (let i = 0; i < 10000; i++) {
      const k = i % durations.length;
      assert.equal(format(1, durations[k]), expected[k]);
    }
  }
  batch();
  const times = [];
  for (let i = 0; i < 11; i++) {
    const start = performance.now();
    batch();
    times.push(performance.now() - start);
  }
  console.log('每万次显示含断言，11 批中位耗时', times.sort((a, b) => a - b)[5].toFixed(3), 'ms');
});
