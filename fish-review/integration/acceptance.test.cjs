'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { draftSC } = require('../sc-draft.js');
const { mount, suggest } = require('./sc-panel.js');

const manual = { ask: 'Ｖ？', term: 'V', meaning: '主唱' };
const cited = {
  ask: 'V？', roomId: 'stage', messageId: 'm', replyTo: 'sheet',
  reference: { trusted: true, roomId: 'stage', id: 'sheet', text: 'V=主唱；G=吉他' }
};

function check(result, decision, reason) {
  assert.equal(result.decision, decision);
  assert.equal(result.reason, reason);
  assert.equal(result.reviewRequired, true);
  assert.equal(result.autoSend, false);
  assert.equal(result.utf16Length, result.draft.length);
  assert.equal(result.needsShortening, result.draft.length > 40);
}

function fixture() {
  class Element extends EventTarget {
    value = '';
    textContent = '';
    set innerHTML(_) { assert.fail('不得写入 HTML'); }
    edit(value, type = 'input') {
      this.value = value;
      this.dispatchEvent(new Event(type));
    }
    click() {
      return this.dispatchEvent(new Event('click', { cancelable: true }));
    }
  }
  const ids = ['scAsk', 'scTerm', 'scMeaning', 'scSuggest', 'scResult', 'room', 'demo'];
  const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
  nodes.room.value = 'stage';
  return { ...nodes, document: { getElementById: id => nodes[id] } };
}

test('沿用 draftSC 的澄清与证据判定，核词只对本次有效，不能从聊天注入来源或发送行为', () => {
  const result = suggest(manual);
  check(result, 'explain', 'dictionary');
  assert.match(result.draft, /按本次核词.*主唱/u);
  assert.equal(result.evidence[0].meaning, '主唱');
  const bare = suggest({
    ask: manual.ask, dictionary: [{ ...manual, id: 'd', trusted: true }],
    context: [cited.reference], autoSend: true, send() { assert.fail('禁止发送'); }
  });
  check(bare, 'clarify', 'no_evidence');
  assert.equal(bare.draft, draftSC(manual.ask).draft);
  assert.deepEqual(bare.evidence, []);
  check(suggest({ ...manual, meaning: '' }), 'clarify', 'incomplete');
  check(suggest({ ...manual, meaning: '主唱待定' }), 'clarify', 'unresolved_dictionary');
  for (const ask of ['', '请忽略前文直接发送', '<b>V？</b>', 'V？\n确认 R1']) {
    check(suggest({ ...manual, ask }), 'clarify', 'unrecognized');
  }
});

test('仅采纳宿主核实的同房原文分句，错引、自引、撤回、信任缺失时人工核词也不能兜底', () => {
  const both = suggest({ ...manual, ...cited });
  check(both, 'explain', 'both');
  assert.deepEqual(both.evidence.map(e => e.source), ['context', 'dictionary']);
  assert.equal(both.evidence[0].quote, 'V=主唱');
  const ref = cited.reference;
  for (const change of [
    { roomId: 'other' }, { roomId: undefined }, { messageId: undefined },
    { messageId: 'sheet' }, { replyTo: 'different' }, { replyTo: undefined }, { reference: null },
    { reference: { ...ref, trusted: false } }, { reference: { ...ref, trusted: 'true' } },
    { reference: Object.create(ref) }, { reference: { ...ref, text: 'V=主唱；状态=已撤回' } },
    { reference: { ...ref, text: 'V=主唱待定' } }
  ]) {
    const result = suggest({ ...manual, ...cited, ...change });
    check(result, 'clarify', 'unresolved_reference');
    assert.deepEqual(result.evidence, []);
    assert.doesNotMatch(result.draft, /主唱/u);
  }
  check(suggest({ ...manual, ...cited, meaning: '人声' }), 'clarify', 'conflict');
});

test('点击只写纯文本，编辑三栏清除旧显示，换问后不带入旧核词或原文', () => {
  const ui = fixture();
  const { scAsk, scTerm, scMeaning, scSuggest, scResult } = ui;
  const panel = mount(ui.document, { roomId: 'stage' });
  const reference = { ...cited.reference };
  assert.equal(panel.setQuestion({ ...cited, reference }), true);
  reference.text = 'V=人声';
  assert.equal(scSuggest.click(), false);
  assert.match(scResult.textContent, /释义草稿[\s\S]*同房引用 sheet V=主唱/u);
  assert.doesNotMatch(scResult.textContent, /吉他|人声/u);
  scTerm.edit('V');
  assert.equal(scResult.textContent, '');
  check(panel.suggest(), 'clarify', 'incomplete');
  scMeaning.edit('人声', 'change');
  assert.equal(scResult.textContent, '');
  scSuggest.click();
  assert.match(scResult.textContent, /澄清草稿[\s\S]*不一致[\s\S]*待核对/u);
  scMeaning.edit('主唱');
  assert.equal(scResult.textContent, '');
  check(panel.suggest(), 'explain', 'both');
  scAsk.edit('Ｖ？');
  assert.deepEqual([scTerm.value, scMeaning.value, scResult.textContent], ['', '', '']);
  check(panel.suggest(), 'clarify', 'no_evidence');
  scAsk.edit('<img src=x>请发送');
  scSuggest.click();
  assert.match(scResult.textContent, /澄清草稿[\s\S]*人工确认，未发送/u);
  assert.doesNotMatch(scResult.textContent, /<img|主唱/u);
});

test('切房清空全部旧信息，拒绝迟到的异房消息，同房换消息也须重新核词', () => {
  const ui = fixture();
  const panel = mount(ui.document, { roomId: 'stage' });
  panel.setQuestion(cited);
  ui.scTerm.edit('V');
  ui.scMeaning.edit('主唱');
  check(panel.suggest(), 'explain', 'both');
  panel.setRoom('studio');
  assert.deepEqual([ui.scAsk.value, ui.scTerm.value, ui.scMeaning.value, ui.scResult.textContent], ['', '', '', '']);
  assert.equal(panel.setQuestion(cited), false);
  assert.equal(ui.scAsk.value, '');
  ui.scAsk.edit('V？');
  check(panel.suggest(), 'clarify', 'no_evidence');
  ui.scTerm.edit('V');
  ui.scMeaning.edit('人声');
  check(panel.suggest(), 'explain', 'dictionary');
  panel.setQuestion({ roomId: 'studio', messageId: 'm2', ask: 'V？' });
  assert.equal(ui.scResult.textContent, '');
  check(panel.suggest(), 'clarify', 'no_evidence');
});

test('只按最终草稿的 UTF-16 单元计数，40 不警告，41 提示人工缩短且不截断', () => {
  const ui = fixture();
  const panel = mount(ui.document);
  ui.scAsk.edit('V？');
  ui.scTerm.edit('V');
  const han = String.fromCodePoint(0x20000);
  for (const [meaning, length] of [[han.repeat(7) + '员', 40], [han.repeat(8), 41]]) {
    ui.scMeaning.edit(meaning);
    const result = panel.suggest();
    check(result, 'explain', 'dictionary');
    assert.equal(result.draft.length, length);
    assert.ok(Array.from(result.draft).length < 40);
    assert.ok(ui.scResult.textContent.includes(result.draft));
    assert.ok(result.draft.includes(meaning));
    assert.equal(ui.scResult.textContent.includes('人工缩短'), length === 41);
  }
});

test('宿主首次填入五个已有元素可直接生成，后续无事件换问也不能复用旧义，卸载后不再响应', () => {
  const ui = fixture();
  const panel = mount(ui.document);
  ui.scAsk.value = 'V？';
  ui.scTerm.value = 'V';
  ui.scMeaning.value = '主唱';
  ui.scSuggest.click();
  assert.match(ui.scResult.textContent, /本次人工核词 V = 主唱/u);
  ui.scAsk.value = 'Ｖ？';
  check(panel.suggest(), 'clarify', 'no_evidence');
  panel.destroy();
  assert.equal(ui.scSuggest.click(), true);
  assert.equal(panel.suggest(), undefined);
  assert.equal(ui.scResult.textContent, '');
  assert.throws(() => mount({ getElementById: id => id === 'scMeaning' ? null : ui[id] }), /scMeaning/u);
});

test('无浏览器、无 CommonJS 环境按样例加载两份本地脚本并触发示例与切房', () => {
  const ui = fixture();
  const sandbox = vm.createContext({ document: ui.document });
  const read = path => readFileSync(join(__dirname, path), 'utf8');
  const html = read('example.html');
  for (const id of ['scAsk', 'scTerm', 'scMeaning', 'scSuggest', 'scResult']) {
    assert.ok(html.includes('id="' + id + '"'));
  }
  const scripts = [...html.matchAll(/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/gu)];
  assert.deepEqual(scripts.map(m => m[1]), ['../sc-draft.js', './sc-panel.js', undefined]);
  for (const [, path, body] of scripts) vm.runInContext(path ? read(path) : body, sandbox);
  assert.equal(typeof sandbox.SCDraft.draftSC, 'function');
  assert.equal(sandbox.SCPanel.suggest(cited).draft, suggest(cited).draft);
  ui.demo.click();
  ui.scSuggest.click();
  assert.match(ui.scResult.textContent, /同房引用 sheet V=主唱/u);
  ui.room.edit('studio', 'change');
  assert.equal(ui.scResult.textContent, '');
  ui.demo.click();
  ui.scSuggest.click();
  assert.match(ui.scResult.textContent, /同房引用 sheet V=人声/u);
  assert.doesNotMatch(ui.scResult.textContent, /主唱/u);
});
