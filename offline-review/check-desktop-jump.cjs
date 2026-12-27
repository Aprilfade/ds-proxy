'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(__dirname + '/desktop-jump.js', 'utf8');
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

class Element {
  constructor() {
    this.handlers = [];
    this.focused = 0;
  }
  addEventListener(type, handler) {
    assert.equal(type, 'click');
    this.handlers.push(handler);
  }
  click() {
    for (const handler of this.handlers) handler();
  }
  focus(options) {
    assert.equal(options?.preventScroll, true);
    this.focused++;
  }
}

function load(missing = []) {
  const elements = new Map();
  for (const id of ['jump-overview', 'jump-composition', 'jump-trend', 'jump-methods',
    'overview-panel', 'composition-panel', 'panel', 'methods']) {
    if (!missing.includes(id)) elements.set(id, new Element());
  }
  const document = { getElementById: id => elements.get(id) };
  vm.runInNewContext(source, { document }, { timeout: 1000 });
  return elements;
}

test('四个区域各绑定一次并聚焦对应目标', () => {
  const elements = load();
  for (const [linkId, targetId] of [
    ['jump-overview', 'overview-panel'], ['jump-composition', 'composition-panel'],
    ['jump-trend', 'panel'], ['jump-methods', 'methods']
  ]) {
    const link = elements.get(linkId);
    link.click();
    assert.equal(elements.get(targetId).focused, 1);
    assert.equal(link.handlers.length, 1);
  }
});

test('缺少单个链接或目标时跳转模块安静降级，其他区域仍可用', () => {
  const elements = load(['jump-composition', 'composition-panel']);
  assert.equal(elements.has('jump-composition'), false);
  elements.get('jump-overview').click();
  elements.get('jump-methods').click();
  assert.equal(elements.get('overview-panel').focused, 1);
  assert.equal(elements.get('methods').focused, 1);
});

test('重复执行脚本只在各自脚本实例内绑定，不写入全局状态', () => {
  const elements = load();
  const sourceAgain = source + '\n';
  vm.runInNewContext(sourceAgain, {
    document: { getElementById: id => elements.get(id) }
  }, { timeout: 1000 });
  elements.get('jump-trend').click();
  assert.equal(elements.get('panel').focused, 2);
  assert.equal(elements.get('jump-trend').handlers.length, 2);
});
