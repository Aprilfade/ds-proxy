'use strict';

const assert = require('node:assert/strict');
const { summarize } = require('./stats.js');
const issue = require('./window-consistency.js');
const minute = 60000;
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

function session(offsets, duration = 120000, startMs = 0, replay = false) {
  const events = offsets.map((t, i) => ({ sessionId: 1, eventId: i + 1, atMs: startMs + t, kind: 'chat' }));
  const endMs = startMs + duration;
  if (replay) {
    const conflict = { ...events[0], eventId: 120, atMs: startMs };
    events.push(events[0], { ...events[0], atMs: endMs }, conflict, { ...conflict, atMs: endMs - 1 });
  }
  return summarize([{ id: 1, startMs, endMs }], events.reverse()).sessions[0];
}

test('覆盖短尾的完整窗给出下限，尾长从 1 毫秒到整分，末毫秒同刻计入', () => {
  for (const tail of [1, 2, 333, 30000, 59999, 60000]) {
    const duration = minute + tail;
    const t = duration - 1;
    const s = session([0, 0, t, t, t], duration);
    assert.equal(s.windowPeak.startMs, tail);
    assert.equal(issue(s, s.peak), null);
    const mixed = { ...s, windowPeak: session([0, 0], duration).windowPeak };
    assert.match(issue(mixed), /第 2 段.*至少.*3 次/);
    assert.equal(issue(mixed, s.peak), issue(mixed));
  }
});

test('相同分钟计数允许不同连续峰，既不合并相邻两段也不强制从固定段起点开窗', () => {
  const a = session([0, 60000]);
  const b = session([1, 60000]);
  assert.deepEqual(a.minutes, b.minutes);
  assert.deepEqual([a, b].map(s => [s.windowPeak.startMs, s.windowPeak.count]), [[0, 1], [1, 2]]);
  const earlier = session([0, 60000, 60000]);
  assert.equal(earlier.peak.index, 1);
  assert.equal(earlier.windowPeak.startMs, 1);
  for (const s of [a, b, earlier]) assert.equal(issue(s), null);
});

test('同高晚窗、漏计完整尾段和跨段只有前段贡献分别拦截，部分覆盖允许少计', () => {
  const late = session([0, 120000], 180000);
  late.windowPeak = session([120000], 180000).windowPeak;
  assert.match(issue(late), /第 1 段.*更早/);
  const partial = session([1, 2, 60000, 60001], 60002);
  partial.windowPeak = session([1, 2, 60000], 60002).windowPeak;
  assert.equal(issue(partial), null);
  const full = session([1, 2, 60000, 60000], 60001);
  full.windowPeak = partial.windowPeak;
  assert.match(issue(full), /完整覆盖.*第 2 段/);
  const left = session([1]);
  left.windowPeak.startMs++;
  left.windowPeak.endMs++;
  // 汇总不可作下限时，仍能单独由贡献位置判断这个窗口并非最早。
  left.stats.count++;
  assert.match(issue(left), /末段没有计入/);
});

test('缺对照时只信时间和校正后总数吻合的分钟表，不采信损坏的固定峰字段', () => {
  const s = session([0, 60000, 60001]);
  s.peak = { index: 0, count: 100, ties: 1 };
  assert.equal(issue(s), null);
  s.windowPeak = session([0]).windowPeak;
  assert.match(issue(s), /第 2 段.*至少.*2 次/);
  for (const edit of [
    t => { t.minutes[1].startMs++; }, t => { t.minutes[1].endMs--; },
    t => { t.stats.count++; }, t => { t.minutes.pop(); },
    t => { t.minutes[1].count = -1; }, t => { t.minutes[1].count = 1.5; }
  ]) {
    const damaged = structuredClone(s);
    edit(damaged);
    assert.equal(issue(damaged), null);
  }
});

test('空对象、越界时间、错段、乱序或不守恒的贡献不给出正峰', () => {
  const s = session([1, 60000]);
  for (const edit of [
    p => { p.count = 0; }, p => { p.count++; }, p => { p.count = '2'; },
    p => { p.startMs--; }, p => { p.startMs = -1; p.endMs = 59999; },
    p => { p.startMs = 60001; p.endMs = 120001; }, p => { delete p.parts; },
    p => { p.parts = []; }, p => { p.parts.reverse(); }, p => { p.parts[0] = null; },
    p => { p.parts[0].index = -1; }, p => { p.parts[1].index = 2; },
    p => { p.parts[0].index = 1; }, p => { p.parts[0].count = 0; },
    p => { p.parts[0].count = 2; p.count++; }, p => { p.parts.push(p.parts[1]); }
  ]) {
    const other = structuredClone(s);
    edit(other.windowPeak);
    assert.match(issue(other), /无效/);
  }
  assert.match(issue({ ...s, windowPeak: {} }), /无效/);
});

test('在时间上下界逐毫秒试遍完整窗，重放、场外和异时冲突均不改变独立参照', () => {
  let runs = 0;
  for (let duration = minute; duration <= minute + 7; duration++) {
    const slots = [0, 1, 2, 6, 59999, 60000, 60001, 60006].filter(t => t < duration);
    for (let mask = 1; mask < 3 ** slots.length; mask++) {
      const offsets = [];
      let x = mask;
      for (const t of slots) {
        for (let i = 0; i < x % 3; i++) offsets.push(t);
        x = Math.floor(x / 3);
      }
      const start = mask % 2 ? Date.UTC(2100, 0, 1) - duration : 0;
      const s = session(offsets, duration, start, true);
      let best = 0;
      let at = 0;
      for (let a = 0; a + minute <= duration; a++) {
        let n = 0;
        for (const t of offsets) if (t >= a && t < a + minute) n++;
        if (n > best) { best = n; at = a; }
      }
      assert.equal(s.stats.duplicates, 1);
      assert.equal(s.stats.conflicts, 2);
      assert.equal(s.stats.outside, 1);
      assert.equal(s.windowPeak.count, best);
      assert.equal(s.windowPeak.startMs, start + at);
      assert.equal(issue(s), null);
      assert.equal(issue(s, s.peak), null);
      runs++;
    }
  }
  assert.equal(runs, 18460);
});

test('逐对混用增量前后的窗口，不能因新增窗外事件而误拦仍正确的峰', () => {
  // 每一位代表一个不同编号。末毫秒的两次能单独构成完整覆盖却漏计的反例。
  const slots = [0, 1, 59999, 60000, 60001, 119999, 120000, 120001, 179999, 180000, 180000];
  const spans = [{ id: 1, startMs: 0, endMs: 180001 }];
  const events = slots.map((atMs, i) => ({ sessionId: 1, eventId: i + 1, atMs, kind: 'chat' }));
  const states = [];
  let same = 0;
  let rejected = 0;
  let pairs = 0;
  for (let mask = 1; mask < 2 ** slots.length; mask++) {
    const s = summarize(spans, events.filter((_, i) => mask & (1 << i))).sessions[0];
    const current = s.windowPeak;
    states[mask] = current;
    // 只增不删且不重号。起点、次数均未变时，窗内事件集也必然未变。
    for (let subset = mask; subset; subset = (subset - 1) & mask) {
      const old = states[subset];
      const mixed = { ...s, windowPeak: old };
      const reason = issue(mixed, s.peak);
      assert.equal(issue(mixed), reason);
      pairs++;
      if (current.startMs === old.startMs && current.count === old.count) {
        assert.equal(reason, null);
        same++;
      } else if (reason) {
        assert.match(reason, /至少|更早|完整覆盖/);
        rejected++;
      }
    }
  }
  assert.equal(pairs, 175099);
  assert.equal(same, 22647);
  // 有些变化只靠分钟汇总无法证明。以后能够核实更多矛盾时允许提高覆盖。
  assert.ok(rejected >= 134638);
});

test('48 小时已核固定峰只读两个贡献段，冻结汇总不访问编号、事件和附注', () => {
  const end = 2880 * minute;
  const s = session([end - 60001, end - 60000], end);
  const reads = [];
  const block = { enumerable: true, get() { assert.fail('不可读取无关字段'); } };
  for (const key of ['id', 'events', 'note', 'windowAudit', 'openings']) Object.defineProperty(s, key, block);
  const minutes = s.minutes;
  for (let i = 0; i < minutes.length; i++) {
    const b = Object.freeze(minutes[i]);
    Object.defineProperty(minutes, i, { get() { reads.push(i); return b; } });
  }
  for (const part of s.windowPeak.parts) Object.freeze(part);
  for (const obj of [minutes, s.windowPeak.parts, s.windowPeak, s.stats, s.peak, s]) Object.freeze(obj);
  assert.equal(issue(s, s.peak), null);
  assert.deepEqual(reads, [2878, 2879]);
  reads.length = 0;
  assert.equal(issue(s), null);
  assert.equal(reads.length, 2882);
});
