'use strict';

const assert = require('node:assert/strict');
const createPosition = require('./session-position.js');
let passed = 0;
function test(name, run) {
  run();
  console.log('通过', ++passed, name);
}

// 只模拟行头、返回链接和可折叠区域。以文档当前焦点判断是否允许取消链接默认行为。
function fixture() {
  const doc = { activeElement: null };
  const details = { hidden: false, open: false };
  const back = {
    addEventListener(name, listener) {
      assert.equal(name, 'click');
      assert.equal(this.activate, undefined);
      this.activate = listener;
    },
    getAttribute(name) {
      assert.equal(name, 'href');
      return this.href;
    }
  };
  const get = id => ({ 'opening-return': back, 'halves-details': details })[id];
  let writes = 0;
  const position = createPosition({ get, node: () => ({ setAttribute() {} }) });
  function add(session, table = 'opening-panel') {
    const button = {
      ownerDocument: doc,
      focus() { doc.activeElement = this; },
      setAttribute(key, value) {
        assert.equal(key, 'aria-current');
        this.current = value;
        writes++;
      }
    };
    position.register(session, table, { append(tag) { button.tag = tag; } }, button);
    return button;
  }
  function follow(hash) {
    back.href = hash;
    doc.activeElement = back;
    let cancelled = false;
    back.activate({ button: 0, preventDefault() { cancelled = true; } });
    if (!cancelled) assert.equal(doc.activeElement, back);
    return cancelled ? doc.activeElement : null;
  }
  return { position, add, follow, details, writes: () => writes };
}

test('不读取场次任何字段，重绘只定位最新按钮，相同场次在两页互不影响', () => {
  const session = new Proxy(Object.freeze({}), {
    get() { assert.fail('不读场次字段'); },
    ownKeys() { assert.fail('不枚举场次'); }
  });
  const first = fixture();
  const second = fixture();
  first.position.select(session);
  const other = second.add(session);
  const old = first.add(session);
  assert.equal(first.follow('#opening-panel'), old);
  assert.equal(second.follow('#opening-panel'), null);
  const latest = first.add(session);
  old.focus = () => assert.fail('不能返回旧行');
  assert.equal(first.follow('#opening-panel'), latest);
  second.position.select(session);
  assert.equal(second.follow('#opening-panel'), other);
  first.position.select({});
  assert.equal(latest.current, 'false');
  assert.equal(other.current, 'true');
  assert.equal(first.follow('#opening-panel'), null);
});

test('32 场任意两次选择，变化表反序跳过三分之一，最多改写两表各两个行头', () => {
  const { position, add, follow, writes } = fixture();
  const sessions = Array.from({ length: 32 }, () => Object.freeze({}));
  const rows = sessions.map(s => add(s));
  const changes = new Map();
  for (let i = 31; i >= 0; i--) {
    if (i % 3) changes.set(i, add(sessions[i], 'opening-halves'));
  }
  position.setFixed(true);
  for (const a of sessions) {
    for (const [index, b] of sessions.entries()) {
      position.select(a);
      const before = writes();
      position.select(b);
      assert.ok(writes() - before <= (a === b ? 0 : 4));
      assert.equal(follow('#opening-panel'), rows[index]);
      assert.equal(follow('#opening-halves'), changes.get(index) || null);
      for (const [i, button] of [...rows.entries(), ...changes]) {
        assert.equal(button.current, String(i === index));
        assert.equal(button.tag.textContent, i === index ? '正在查看' : '');
      }
    }
  }
});

test('目标缺失、隐藏、禁用或无法接收焦点时保留原链接，恢复后仍能返回', () => {
  const { position, add, follow, details } = fixture();
  const s = {};
  position.select(s);
  assert.equal(follow('#opening-panel'), null);
  const button = add(s);
  for (const hash of ['#panel', '', null]) assert.equal(follow(hash), null);
  for (const attr of ['hidden', 'disabled']) {
    button[attr] = true;
    assert.equal(follow('#opening-panel'), null);
    button[attr] = false;
  }
  const focus = button.focus;
  button.focus = () => {};
  assert.equal(follow('#opening-panel'), null);
  button.focus = focus;
  assert.equal(follow('#opening-panel'), button);
  const change = add(s, 'opening-halves');
  assert.equal(follow('#opening-halves'), null);
  position.setFixed(true);
  details.hidden = true;
  assert.equal(follow('#opening-halves'), null);
  assert.equal(details.open, false);
  details.hidden = false;
  assert.equal(follow('#opening-halves'), change);
  assert.equal(details.open, true);
});
