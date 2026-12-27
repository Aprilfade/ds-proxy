'use strict';

const assert = require('node:assert/strict');
const { LIMITS } = require('./stats.js');
const build = require('./session-start.js');
const full = ms => new Date(ms + 28800000).toISOString().replace('T', ' ').slice(0, ms % 1000 ? 23 : 19);
const entries = times => times.map(startMs => ({ startMs }));
let passed = 0;
function test(name, run) {
  run();
  console.log('通过', ++passed, name);
}

test('起点、闰日、进位到新年及最后一毫秒均能按偏移量还原原始开场', () => {
  const times = [0, Date.UTC(2024, 1, 29, 15, 59, 59, 999), Date.UTC(2026, 11, 31, 16), Date.UTC(2100, 0, 1) - 1];
  const labels = ['1970-01-01 08:00:00', '2024-02-29 23:59:59.999', '2027-01-01 00:00:00', '2100-01-01 07:59:59.999'];
  const starts = build(entries(times), full);
  times.forEach((ms, i) => {
    const item = starts.get(ms);
    assert.equal(item.text, labels[i]);
    assert.equal(item.ties, 1);
    assert.equal(Date.parse(item.dateTime), ms);
  });
});

test('同分内逐毫秒扫描，按整场上限分批核对机器时间与显示精度', () => {
  const start = Date.UTC(2026, 11, 31, 15, 59);
  for (let offset = 0; offset < 60000; offset += LIMITS.sessions) {
    const times = Array.from({ length: Math.min(LIMITS.sessions, 60000 - offset) }, (_, i) => start + offset + i);
    const result = build(entries(times), full);
    assert.equal(result.size, times.length);
    for (const ms of times) {
      const item = result.get(ms);
      assert.equal(Date.parse(item.dateTime), ms);
      assert.equal(item.text.length, ms % 1000 ? 23 : 19);
      assert.equal(item.ties, 1);
    }
  }
});

test('只用开场时间，冻结输入可复用，每个不同时刻只格式化一次', () => {
  const data = Object.freeze([1, 0, 1, 60001, 1, 0].map(startMs => Object.freeze({
    startMs, get id() { assert.fail('不读场次号'); }, get minutes() { assert.fail('不读分钟表'); },
    get events() { assert.fail('不读事件'); }, get note() { assert.fail('不读附注'); }
  })));
  let calls = 0;
  const result = build(data, ms => { calls++; return full(ms); });
  assert.equal(calls, 3);
  assert.deepEqual([0, 1, 60001].map(ms => result.get(ms).ties), [2, 3, 1]);
  for (const item of result.values()) assert.deepEqual(Object.keys(item).sort(), ['dateTime', 'text', 'ties']);
  result.get(1).ties = 99;
  assert.equal(build(data, full).get(1).ties, 3);
});

test('空数组与非法时间分开，遇到不合法场次不报告不完整的同刻场数', () => {
  assert.equal(build([], full).size, 0);
  assert.equal(build(null, full), null);
  assert.equal(build(entries([1])), null);
  for (const startMs of [-1, NaN, Infinity, 1.2, null, undefined, '1', Date.UTC(2100, 0, 1)]) {
    assert.equal(build(entries([1, 1, startMs]), full), null);
  }
});

test('32 场按同刻、相邻毫秒和混合分布逆序，逐场直接比较独立核对', () => {
  for (let width = 1; width <= LIMITS.sessions; width++) {
    const times = Array.from({ length: LIMITS.sessions }, (_, i) => i % width);
    const starts = build(entries(times.slice().reverse()), full);
    assert.equal(starts.size, width);
    for (const ms of times) assert.equal(starts.get(ms).ties, times.filter(t => t === ms).length);
  }
});
