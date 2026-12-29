'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createEchoHost } = require('./echo-host');

const room = { roomId: 'A', generation: 1 };

function fixture() {
  let time = 100;
  const calls = [];
  const host = createEchoHost({ now: () => time, onMiss: (...args) => calls.push(args) });
  return { ...host, calls, advance(ms) { time += ms; } };
}

test('同房同文逐条核销，非同文和多余回显不命中', () => {
  const h = fixture();
  const first = h.sent(room, '收到');
  const second = h.sent(room, '收到');
  assert.notEqual(first.id, second.id);
  assert.equal(h.seen(room, '收到！'), false);
  assert.equal(h.seen(room, '收到'), true);
  assert.equal(h.seen(room, '收到'), true);
  assert.equal(h.seen(room, '收到'), false);
  h.advance(6000);
  assert.equal(h.expire(room), 0);
  assert.deepEqual(h.calls, []);
});

test('跨房同文不能互相核销或清理', () => {
  const h = fixture();
  const other = { roomId: 'B', generation: 1 };
  h.sent(room, '收到');
  assert.equal(h.seen(other, '收到'), false);
  const { id } = h.sent(other, '收到');
  assert.equal(h.seen(room, '收到'), true);
  h.advance(6000);
  assert.equal(h.expire(room), 0);
  assert.deepEqual(h.calls, []);
  assert.equal(h.expire(other), 1);
  assert.deepEqual(h.calls.map(([e]) => [e.roomId, e.id]), [['B', id]]);
});

test('换代丢弃旧记录，旧代不能登记、核销或触发新代过期', () => {
  const h = fixture();
  const next = { ...room, generation: 2 };
  h.sent(room, '旧消息');
  assert.equal(h.seen(next, '旧消息'), false);
  const { id } = h.sent(next, '新消息');
  assert.equal(h.sent(room, '迟到'), null);
  assert.equal(h.seen(room, '新消息'), false);
  h.advance(6000);
  assert.equal(h.expire(room), 0);
  assert.deepEqual(h.calls, []);
  assert.equal(h.expire(next), 1);
  assert.deepEqual(h.calls.map(([e]) => [e.generation, e.id]), [[2, id]]);
});

test('提及区分对象，兼容全角分隔符和省略提及的回显', () => {
  const h = fixture();
  h.sent(room, '@小鱼 早安');
  h.sent(room, '＠小猫：早安');
  assert.equal(h.seen(room, '@小狗 早安'), false);
  assert.equal(h.seen(room, '@小猫, 早安'), true);
  assert.equal(h.seen(room, '@小猫 早安'), false);
  assert.equal(h.seen(room, '早安'), true);
  assert.equal(h.seen(room, '@小鱼 早安'), false);
});

test('六秒边界逐条过期，回调只收到一个冻结摘要，优先摘要化审计文本', () => {
  const h = fixture();
  const ctx = { ...room, extra: '上下文私有内容' };
  const first = h.sent(ctx, '@小鱼 正文', '审计文本');
  const second = h.sent(ctx, '@小鱼 正文');
  h.advance(5999);
  assert.equal(h.expire(ctx), 0);
  assert.deepEqual(h.calls, []);
  h.advance(1);
  assert.equal(h.expire(ctx), 2);
  assert.equal(h.expire(ctx), 0);
  assert.equal(h.seen(ctx, '正文'), false);
  const digest = text => createHash('sha256').update(text).digest('hex');
  assert.deepEqual(h.calls, [
    [{ ...room, id: first.id, at: 100, digest: digest('审计文本') }],
    [{ ...room, id: second.id, at: 100, digest: digest('@小鱼 正文') }],
  ]);
  for (const [event] of h.calls) {
    assert.ok(Object.isFrozen(event));
    assert.deepEqual(Reflect.ownKeys(event).sort(), ['at', 'digest', 'generation', 'id', 'roomId']);
  }
});

test('发送和接收也会清理到期记录，失败回调重入时仍每条只通知一次', () => {
  let time = 0;
  const ids = [];
  const nested = [];
  const h = createEchoHost({
    now: () => time,
    onMiss(event) {
      ids.push(event.id);
      nested.push(h.expire(room));
      throw new Error('模拟诊断失败');
    },
  });
  const first = h.sent(room, '甲');
  const second = h.sent(room, '乙');
  time = 6000;
  const third = h.sent(room, '丙');
  assert.deepEqual(ids, [first.id, second.id]);
  time = 12000;
  assert.equal(h.seen(room, '丙'), false);
  assert.equal(h.expire(room), 0);
  assert.deepEqual(ids, [first.id, second.id, third.id]);
  assert.deepEqual(nested, [0, 0, 0]);
});
