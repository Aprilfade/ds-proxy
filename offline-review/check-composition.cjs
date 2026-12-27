'use strict';

const assert = require('node:assert/strict');
const { summarizeComposition } = require('./composition-panel.js');

let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

test('校正后三类次数以合计互动作分母，并保留精确小数比例', () => {
  const result = summarizeComposition({ count: 7, kinds: { chat: 3, gift: 2, sc: 2 } });
  assert.equal(result.ok, true);
  assert.equal(result.denominator, 7);
  assert.deepEqual(result.rows.map(row => [row.label, row.count]), [
    ['弹幕', 3], ['礼物', 2], ['醒目留言', 2]
  ]);
  assert.deepEqual(result.rows.map(row => row.share), [3 / 7, 2 / 7, 2 / 7]);
});

test('零互动保留三类零值，但明确没有比例分母', () => {
  const result = summarizeComposition({ count: 0, kinds: { chat: 0, gift: 0, sc: 0 } });
  assert.equal(result.ok, true);
  assert.equal(result.denominator, 0);
  assert.ok(result.rows.every(row => row.count === 0 && row.share === null));
});

test('分类缺项、负数、非整数和不守恒均停用整块构成', () => {
  const cases = [
    { count: 3, kinds: { chat: 2, gift: 1 } },
    { count: 3, kinds: { chat: -1, gift: 2, sc: 2 } },
    { count: 3, kinds: { chat: 1.5, gift: 1, sc: 1 } },
    { count: 3, kinds: { chat: 1, gift: 1, sc: 0 } },
    { count: '3', kinds: { chat: 1, gift: 1, sc: 1 } }
  ];
  for (const input of cases) {
    const result = summarizeComposition(input);
    assert.equal(result.ok, false);
    assert.equal(result.rows, undefined);
  }
});

test('只读分类字段，不把事件、身份或原文带入结果', () => {
  const result = summarizeComposition({
    count: 1, kinds: { chat: 1, gift: 0, sc: 0 }, eventId: '合成附注',
    uid: '匿名编号', text: '合成原文'
  });
  assert.equal(result.ok, true);
  assert.doesNotMatch(JSON.stringify(result), /eventId|uid|text|合成附注|匿名编号|合成原文/);
});

test('分类求和超出安全整数时拒绝发布，输入对象保持不变', () => {
  const input = { count: Number.MAX_SAFE_INTEGER, kinds: { chat: Number.MAX_SAFE_INTEGER, gift: 1, sc: 0 } };
  const snapshot = JSON.stringify(input);
  const result = summarizeComposition(input);
  assert.equal(result.ok, false);
  assert.equal(JSON.stringify(input), snapshot);
});
