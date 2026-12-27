'use strict';

const assert = require('node:assert/strict');
const { summarize, LIMITS } = require('./stats.js');
const sample = require('./sample.js');
const scales = require('./trend-scale.js');
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('内置场次全场双柱与单柱上限分别由两种固定峰决定', () => {
  const { spans, events } = sample();
  const { sessions } = summarize(spans, events);
  assert.deepEqual(sessions.map(s => {
    const { both, net } = scales(s.rawPeak?.count ?? 0, s.peak?.count ?? 0);
    return [both.top, net.top, net.step];
  }), [[24, 20, 5], [16, 16, 4], [4, 1, 1]]);
});

test('计入次数不超过四时每格一次，零次仍有正分母，较大值只补到最近的整格', () => {
  const tops = [1, 1, 2, 3, 4, 6, 6, 8, 8, 9, 12, 12, 12, 16];
  tops.forEach((top, count) => {
    const { both, net } = scales(4096, count);
    assert.equal(net.top, top);
    assert.equal(net.step, count <= 4 ? 1 : count <= 8 ? 2 : count <= 12 ? 3 : 4);
    assert.equal(net.label.includes('本场计入 0 次'), !count);
    assert.equal(both.label.includes('上限调至'), count > 0);
    assert.ok(net.label.includes('0–' + top + ' 次'));
    assert.ok(net.label.includes('每格 ' + net.step + ' 次'));
  });
  assert.doesNotMatch(scales(7, 7).both.label, /上限调至/);
});

test('按整场校正，跨页异时冲突整组消失，跨场复用编号独立，边界行不会抬高峰值', () => {
  const spans = [1, 2].map(id => ({ id, startMs: 1, endMs: 720002 }));
  const at = (sessionId, eventId, atMs) => ({ sessionId, eventId, atMs, kind: 'chat' });
  const events = [
    ...Array(45).fill(at(1, 1, 1)), at(1, 1, 720001), at(1, 2, 60000), at(1, 3, 60001),
    at(1, 2, 720002), at(1, 4, 0), at(2, 1, 1), at(2, 2, 1), at(2, 2, 1), at(3, 1, 1)
  ];
  for (const order of [events, events.slice().reverse()]) {
    const { sessions: [a, b], totals } = summarize(spans, order);
    assert.deepEqual([a.stats.conflicts, b.stats.duplicates, totals.outside, totals.unassigned], [46, 1, 2, 1]);
    assert.deepEqual([totals.count, totals.durationMs], [4, 1440002]);
    assert.equal(a.windowPeak.count, 2);
    assert.equal(a.peak.ties, 2);
    assert.deepEqual(scales(a.rawPeak.count, a.peak.count), scales(46, 1));
    assert.deepEqual(scales(b.rawPeak.count, b.peak.count), scales(3, 2));
  }
});

test('拒绝非法、计入高于有效行和取整溢出的输入，不推断缺失的峰值', () => {
  for (const bad of [undefined, null, true, '1', {}, [], -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.equal(scales(bad, 0), null);
    assert.equal(scales(100, bad), null);
  }
  assert.equal(scales(1, 2), null);
  assert.equal(scales(0, 0).net.top, 1);
});

test('只返回刻度及说明，修改一次结果不影响下一次，重放量不进入单柱', () => {
  const result = scales(4000, 5);
  assert.deepEqual(Object.keys(result).sort(), ['both', 'net']);
  for (const axis of Object.values(result)) assert.deepEqual(Object.keys(axis).sort(), ['label', 'step', 'top']);
  assert.deepEqual(result.net, scales(5, 5).net);
  result.net.top = 99;
  assert.equal(scales(4000, 5).net.top, 6);
});

test('逐一核对许可范围内全部峰高，保留双柱四等分，单柱步长和格数都是满足覆盖的最小整数', () => {
  for (let n = 0; n <= LIMITS.events; n++) {
    const { both, net } = scales(n, n);
    assert.equal(both.top, 4 * Math.max(1, Math.ceil(n / 4)));
    assert.equal(both.top, both.step * 4);
    for (const { step, top } of [both, net]) {
      assert.ok(Number.isInteger(step) && step > 0 && top > 0 && top >= n);
      assert.ok(top % step === 0 && top / step <= 4);
      assert.ok(step === 1 || (step - 1) * 4 < n);
    }
    assert.ok(net.top <= both.top && (n === 0 || net.top - net.step < n));
    assert.deepEqual(scales(LIMITS.events, n).net, net);
  }
  console.log('参照', LIMITS.events + 1, '档峰高逐一校验，另与最大有效行峰的单柱结果对照');
});
