'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { summarize } = require('./stats.js');
const buildTrendAxis = require('./trend-axis.js');
const minute = 60000;
const base = Date.UTC(2026, 11, 31, 15, 59);
const span = (startMs, duration) => ({ id: 1, startMs, endMs: startMs + duration });
const session = (startMs, duration) => summarize([span(startMs, duration)], []).sessions[0];
const full = ms => new Date(ms + 28800000).toISOString().slice(0, ms % 1000 ? 23 : 19).replace('T', ' ');
const axis = (s, offset = 0) => buildTrendAxis(s, offset, s.minutes.slice(offset, offset + 12), full);
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('复现同图的五个开场，整分简写，非整分不截断秒和毫秒', () => {
  for (const [delay, suffix] of [[0, ''], [1, ':00.001'], [33000, ':33'], [33987, ':33.987'], [59999, ':59.999']]) {
    const result = axis(session(base + delay, 2 * minute));
    assert.deepEqual(result.ticks, [
      { time: '23:59' + suffix, date: '12-31' }, { time: '00:00' + suffix, date: '01-01' }
    ]);
    assert.equal(result.tail, '');
    assert.equal(result.precise, delay > 0);
    assert.ok(result.period.includes('2026-12-31 23:59') && result.period.includes('2027-01-01 00:01'));
  }
});

test('午夜恰好结束只标一个日期，跨午夜有第二个起点才在两根柱下标日期', () => {
  const single = axis(session(base, minute));
  assert.equal(single.period, '本页 2026-12-31 23:59:00 – 2027-01-01 00:00:00 · UTC+08:00 · 不含终点');
  assert.deepEqual(single.ticks, [{ time: '23:59', date: '' }]);
  const cross = axis(session(base - minute, 4 * minute));
  assert.deepEqual(cross.ticks.map(t => t.date), ['12-31', '', '01-01', '']);
  const partial = axis(session(base + 59999, 2));
  assert.equal(partial.ticks.length, 1);
  assert.equal(partial.ticks[0].date, '');
  assert.match(partial.period, /23:59:59\.999 – 2027-01-01 00:00:00\.001/);
  assert.match(partial.tail, /0\.002 秒/);
});

test('翻页保持开场偏移，非末页不标尾段，末页使用全场序号', () => {
  const s = session(base - 11 * minute + 987, 12 * minute + 1);
  const first = axis(s);
  const last = axis(s, 12);
  assert.equal(first.ticks.length, 12);
  assert.equal(first.ticks[11].time, '23:59:00.987');
  assert.equal(first.tail, '');
  assert.match(first.period, /2027-01-01 00:00:00\.987/);
  assert.deepEqual(last.ticks, [{ time: '00:00:00.987', date: '' }]);
  assert.match(last.period, /2027-01-01 00:00:00\.987 – 00:00:00\.988/);
  assert.match(last.tail, /第 13 段仅 0\.001 秒/);
});

test('最早时刻、闰日和时间上限均按固定偏移换日，不依赖系统时区', () => {
  assert.equal(axis(session(0, minute)).ticks[0].time, '08:00');
  const leap = axis(session(Date.UTC(2024, 1, 29, 15, 59, 1), 2 * minute));
  assert.deepEqual(leap.ticks.map(t => t.date), ['02-29', '03-01']);
  assert.equal(leap.ticks[1].time, '00:00:01');
  const last = axis(session(Date.UTC(2100, 0, 1) - 1, 1));
  assert.equal(last.ticks[0].time, '07:59:59.999');
  assert.match(last.period, /2100-01-01 07:59:59\.999 – 08:00:00/);
});

test('混用分段快照时缺尾段、时长不符或本页缺行均拒绝时间标注', () => {
  const s = session(1234, 12 * minute + 1);
  const truncated = { ...s, minutes: s.minutes.slice(0, 12) };
  assert.equal(axis(truncated), null);
  assert.equal(axis({ ...s, stats: { durationMs: 12 * minute } }), null);
  assert.equal(buildTrendAxis(s, 0, s.minutes.slice(0, 11), full), null);
  assert.equal(buildTrendAxis(s, 1, s.minutes.slice(1), full), null);
});

test('错序、错位一毫秒、缺边界、越界和不合法时刻不猜测', () => {
  const s = session(0, 2 * minute);
  const [a, b] = s.minutes;
  for (const buckets of [
    [], null, [a, b, b], [a, null], [b, a], [{ ...a, startMs: 1 }, b],
    [a, { ...b, endMs: b.endMs - 1 }], [a, { startMs: b.startMs }], new Array(2)
  ]) assert.equal(buildTrendAxis(s, 0, buckets, full), null);
  for (const offset of [-1, 0.5, NaN, 1, 24]) assert.equal(buildTrendAxis(s, offset, s.minutes, full), null);
  for (const startMs of [-1, 0.1, s.endMs, Infinity]) assert.equal(axis({ ...s, startMs }), null);
  assert.equal(axis({ ...s, endMs: Date.UTC(2100, 0, 1) + 1 }), null);
  assert.equal(buildTrendAxis(s, 0, s.minutes, null), null);
});

test('输出仅含时间和尾段说明，冻结输入可复算，返回值相互独立', () => {
  const s = session(base + 1, minute + 1);
  s.id = 973421;
  for (const b of s.minutes) {
    b.extra = '合成附注';
    Object.freeze(b);
  }
  Object.freeze(s.minutes);
  Object.freeze(s.stats);
  Object.freeze(s);
  const before = axis(s);
  assert.deepEqual(Object.keys(before).sort(), ['period', 'precise', 'tail', 'ticks']);
  for (const t of before.ticks) assert.deepEqual(Object.keys(t).sort(), ['date', 'time']);
  assert.doesNotMatch(JSON.stringify(before), /973421|合成附注|eventId|atMs|startMs|endMs/);
  before.ticks[0].time = '';
  assert.equal(axis(s).ticks[0].time, '23:59:00.001');
});

// 参照时钟直接按整数取余，日期用 UTC 日历进位，不使用页面的 ISO 切片。
function reference(ms) {
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  const d = new Date(ms);
  d.setUTCHours(d.getUTCHours() + 8);
  const date = pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  const h = (Math.floor(ms / 3600000) + 8) % 24;
  const m = Math.floor(ms / minute) % 60;
  const sec = Math.floor(ms / 1000) % 60;
  let time = pad(h) + ':' + pad(m);
  if (ms % minute) time += ':' + pad(sec);
  if (ms % 1000) time += '.' + pad(ms % 1000, 3);
  return { time, date };
}

test('96 场固定种子逐页核对时间、换日标识、尾段长度与覆盖范围', () => {
  let seed = 8;
  const random = limit => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * limit);
  };
  for (let i = 0; i < 96; i++) {
    const start = Date.UTC(1971 + random(128), random(12), 1 + random(28), 15, 59)
      - random(32) * minute + [0, 1, 59999, random(minute)][i % 4];
    const length = random(50) * minute + [1, 59999, 60000, 1 + random(60000)][random(4)];
    const s = session(start, length);
    let seen = 0;
    for (let p = 0; p < s.minutes.length; p += 12) {
      const r = axis(s, p);
      const expected = [];
      for (let t = start + p * minute; t < s.endMs && expected.length < 12; t += minute) {
        expected.push(reference(t));
      }
      const crossing = new Set(expected.map(t => t.date)).size > 1;
      const labels = expected.map((t, j) => ({
        time: t.time, date: crossing && (!j || expected[j - 1].date !== t.date) ? t.date : ''
      }));
      assert.deepEqual(r.ticks, labels);
      seen += expected.length;
      const duration = length - (seen - 1) * minute;
      assert.equal(r.tail, duration < minute ? '第 ' + seen + ' 段仅 ' + duration / 1000 + ' 秒，按实际次数显示' : '');
    }
    assert.equal(seen, Math.ceil(length / minute));
  }
});

test('48 小时共 240 页，单页最多格式化 12 个起点和一个终点，未读取相邻页内容', () => {
  const s = session(base + 33987, 2880 * minute);
  let calls = 0;
  const format = t => { calls++; return full(t); };
  const start = performance.now();
  for (let i = 0; i < 2880; i += 12) {
    const page = buildTrendAxis(s, i, s.minutes.slice(i, i + 12), format);
    assert.equal(page.ticks.length, 12);
    assert.equal(page.tail, '');
  }
  const elapsed = performance.now() - start;
  assert.equal(calls, 240 * 13);
  const last = axis(s, 2868);
  const partial = new Array(2880);
  for (let i = 2868; i < 2880; i++) partial[i] = s.minutes[i];
  assert.deepEqual(axis({ ...s, minutes: partial }, 2868), last);
  console.log('容量 2880 段、240 页、' + calls + ' 次格式化，整场逐页核验 ' + elapsed.toFixed(3) + ' ms');
});

test('不足一分钟时分别显示实长与排他的观察终点', () => {
  const a = axis(session(base + 59999, 60001));
  assert.equal(a.tail, '第 2 段仅 0.001 秒，按实际次数显示');
  assert.equal(a.period, '本页 2026-12-31 23:59:59.999 – 2027-01-01 00:01:00 · UTC+08:00 · 不含终点');
  const b = axis(session(base, 1));
  assert.equal(b.tail, '第 1 段仅 0.001 秒，按实际次数显示');
  assert.equal(b.period, '本页 2026-12-31 23:59:00 – 23:59:00.001 · UTC+08:00 · 不含终点');
  assert.deepEqual(b.ticks, [{ time: '23:59', date: '' }]);
  assert.equal(axis(session(base, 59999)).tail, '第 1 段仅 59.999 秒，按实际次数显示');
  assert.equal(axis(session(base, 60000)).tail, '');
});
