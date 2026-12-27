'use strict';

// 单进程运行页面原脚本，仅模拟用到的 DOM 方法，不模拟浏览器排版。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const html = read('index.html');
const css = read('review.css');
const scripts = ['stats.js', 'sample.js', 'composition-panel.js', 'quality-panel.js', 'session-rollup-contract.js', 'session-rollup.js', 'desktop-jump.js', 'window-audit.js', 'window-absence.js', 'window-consistency.js',
  'window-panel.js', 'fixed-opening.js',
  'opening-halves.js', 'opening-audit.js', 'session-position.js', 'opening-panel.js', 'correction-panel.js',
  'trend-axis.js', 'trend-contract.js', 'minute-range.js', 'trend-scale.js', 'peak-index.js',
  'peak-comparison.js', 'peak-tail.js', 'session-start.js', 'sparse-rate.js', 'short-rate.js', 'view.js'];
const source = scripts.map(read);
let passed = 0;
function test(title, run) {
  run();
  console.log('通过', ++passed, title);
}

class Element {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.handlers = {};
    this.children = [];
    this.text = '';
  }
  set textContent(t) { this.text = String(t); this.children = []; }
  get textContent() { return this.text + this.children.map(el => el.textContent).join(''); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.text = ''; this.children = items; }
  addEventListener(name, fn) {
    assert.ok(!this.handlers[name], '同一控件不应重复绑定');
    this.handlers[name] = fn;
  }
  click() { this.handlers.click(); }
  focus() { this.focused = true; }
}

function load(sample, stats, skipScript) {
  const elements = new Map();
  for (const m of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const el = new Element(m[1]);
    el.hidden = /\bhidden\b/.test(m[0]);
    assert.ok(!elements.has(m[2]));
    elements.set(m[2], el);
  }
  function get(id) {
    assert.ok(elements.has(id), '引用了不存在的页面元素');
    return elements.get(id);
  }
  const document = {
    getElementById: get,
    createElement: name => new Element(name),
    createElementNS: (ns, name) => new Element(name)
  };
  // 仅提供 UTC 构造及 ISO 输出，误用宿主本地时间会使验收失败。
  class UTCDate {
    static UTC = Date.UTC;
    constructor(ms) { this.ms = ms; }
    toISOString() { return new Date(this.ms).toISOString(); }
  }
  const context = vm.createContext({ document, Date: UTCDate });
  const run = code => new vm.Script(code).runInContext(context, { timeout: 2000 });
  if (stats) context.ReviewStats = stats;
  else run(source[0]);
  if (sample === undefined) run(source[1]);
  else if (sample) context.makeReviewSample = () => sample;
  for (let i = 2; i < scripts.length; i++) {
    if (scripts[i] !== skipScript) run(source[i]);
  }
  return get;
}

test('本地脚本顺序、内嵌策略和离线边界', () => {
  assert.deepEqual(Array.from(html.matchAll(/<script defer src="\.\/([\w.-]+)"><\/script>/g), m => m[1]), scripts);
  assert.match(html, /default-src 'none'.*connect-src 'none'/);
  assert.ok(!/<form|<input|<iframe|\b(?:src|href)="(?!\.\/|#)/i.test(html));
  assert.ok(!/@import|url\s*\(/i.test(css));
  assert.ok(!/fetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB|innerHTML|require\s*\(|console\./.test(source.join('\n')));
});

test('可访问性结构、标题关联、焦点与高对比样式', () => {
  assert.match(html, /lang="zh-CN"/);
  assert.match(html, /<nav class="skip-links" aria-label="复盘区域快速跳转">/);
  assert.deepEqual(Array.from(html.matchAll(/<a class="skip" id="([^"]+)" href="([^"]+)"/g), m => [m[1], m[2]]), [
    ['jump-overview', '#overview-panel'], ['jump-composition', '#composition-panel'],
    ['jump-trend', '#panel'], ['jump-methods', '#methods']
  ]);
  assert.match(html, /id="feedback" role="status" aria-atomic="true"/);
  assert.match(html, /<details id="minute-details" open>/);
  const tables = Array.from(html.matchAll(/<table>([\s\S]*?)<\/table>/g), m => m[1]);
  assert.deepEqual(tables.map(table => (table.match(/scope="col"/g) || []).length), [7, 3, 6, 4, 4]);
  const get = load();
  for (const m of html.matchAll(/(?:aria-labelledby="|href="#)([\w-]+)"/g)) get(m[1]);
  assert.match(css, /:focus-visible/);
  assert.match(css, /forced-colors: active/);
  assert.match(css, /overflow-x: auto/);
  assert.match(css, /@media \(max-width: 42rem\)/);
  assert.match(html, /页面顶部提供合计概览、互动构成、本场趋势和统计口径的键盘跳转/);
});

test('按场次汇总表显示校正分母、峰值和排除原因，不泄露事件字段', () => {
  const get = load();
  const panel = get('session-rollup-panel');
  assert.equal(panel.hidden, false);
  assert.match(get('session-rollup-status').textContent, /按场次汇总 3 场.*校正后互动 227 次为全场分母.*排除 20 行.*UTC\+08:00/);
  const rows = get('session-rollup-rows').children;
  assert.equal(rows.length, 3);
  assert.deepEqual(Array.from(rows, row => row.children.map(cell => cell.textContent)), [
    ['场次 01', '11 分钟 30 秒', '96 次（分母）', '8.35 次', '116 行', '20 行（重复 18，冲突 2，排除率 17.2%）', '第 9 段 · 18 次'],
    ['场次 02', '24 分钟', '131 次（分母）', '5.46 次', '131 行', '0 行（重复 0，冲突 0，排除率 0.0%）', '第 14 段 · 15 次（并列 2）'],
    ['场次 03', '6 分钟', '0 次（分母）', '0.00 次', '0 行', '0 行（重复 0，冲突 0，无排除率分母）', '无计入峰值']
  ]);
  assert.doesNotMatch(panel.textContent, /eventId|uid|text|原文|场次编号/);
});

test('移除场次汇总模块时原有复盘仍可用', () => {
  const get = load(undefined, undefined, 'session-rollup.js');
  assert.equal(get('session-rollup-panel').hidden, true);
  assert.match(get('overview-title').textContent, /227 次互动/);
  assert.equal(get('composition-panel').hidden, false);
});

test('复盘区域跳转链接聚焦对应区块并保留原生锚点', () => {
  const get = load();
  for (const [link, target] of [
    ['jump-overview', 'overview-panel'], ['jump-composition', 'composition-panel'],
    ['jump-trend', 'panel'], ['jump-methods', 'methods']
  ]) {
    get(link).click();
    assert.equal(get(target).focused, true);
  }
});

test('合计构成面板按校正后分类给出分母与占比，不泄露事件字段', () => {
  const get = load();
  const panel = get('composition-panel');
  assert.equal(panel.hidden, false);
  assert.match(get('composition-status').textContent, /分母为合计校正后互动 227 次/);
  const rows = get('composition-rows').children;
  assert.equal(rows.length, 3);
  assert.deepEqual(Array.from(rows, row => row.children.map(cell => cell.textContent)), [
    ['弹幕', '179 次', '78.9%'], ['礼物', '36 次', '15.9%'], ['醒目留言', '12 次', '5.3%']
  ]);
  assert.doesNotMatch(get('composition-panel').textContent, /eventId|uid|text|合成附注/);
});

test('构成不守恒时保留面板但不给出误导性分类表', () => {
  const current = require('./stats.js');
  const get = load(undefined, {
    ...current,
    summarize(...args) {
      const result = current.summarize(...args);
      result.totals.kinds.chat++;
      return result;
    }
  });
  assert.equal(get('composition-panel').hidden, false);
  assert.match(get('composition-status').textContent, /分类合计与校正后互动次数不一致/);
  assert.equal(get('composition-rows').children.length, 0);
});

test('移除构成模块时原有复盘仍可回退，统计和峰值不受影响', () => {
  const get = load(undefined, undefined, 'composition-panel.js');
  assert.equal(get('composition-panel').hidden, true);
  assert.match(get('overview-title').textContent, /227 次互动/);
  assert.equal(get('count').textContent, '96 次');
  assert.equal(get('window-count').textContent, '30 次');
});

test('移除跳转模块时原页面仍可加载，原有统计和构成卡片不变', () => {
  const get = load(undefined, undefined, 'desktop-jump.js');
  assert.equal(get('composition-panel').hidden, false);
  assert.match(get('overview-title').textContent, /227 次互动/);
  assert.equal(get('jump-composition').handlers.click, undefined);
});

test('无场次时不生成构成表，也不把零次误写成有分母', () => {
  const get = load({ spans: [], events: [] });
  assert.equal(get('review').hidden, true);
  assert.equal(get('composition-panel').hidden, true);
  assert.match(get('notice').textContent, /没有可复盘的场次/);
});

function yearEndMinutes() {
  const spans = [2026, 2027].map((year, i) => {
    const startMs = Date.UTC(year, 11, 31, 15, 47, 59, 999);
    return { id: i + 1, startMs, endMs: startMs + 13 * 60000 };
  });
  const events = spans.flatMap(({ id, startMs }) => [0, 0, 1].map(n => ({
    sessionId: id, eventId: n + 1, atMs: startMs + 720000 + n, kind: 'chat'
  })));
  return { spans, events };
}

test('从固定峰、连续峰和重复原因跨页定位，年份不同的第 13 段能在焦点行上区分', () => {
  const sample = yearEndMinutes();
  const get = load(sample);
  assert.match(get('overview-title').textContent, /4 次互动.*26 分 0 秒.*0\.15 次/);
  assert.match(get('balance').textContent, /6 行 = 计入 4 \+ 重复 2/);
  for (const i of [0, 1, 0]) {
    get('choices').children[i].click();
    const { startMs, endMs } = sample.spans[i];
    const start = (2026 + i) + '-12-31 23:59:59.999';
    const end = (2027 + i) + '-01-01 00:00:59.999';
    for (const target of [get('jump'), get('window-parts').children[0], get('correction-actions').children[0]]) {
      get('minute-details').open = false;
      target.click();
      const [th, ...counts] = get('minute-rows').children[0].children;
      assert.equal(get('minute-details').open, true);
      assert.equal(th.focused, true);
      assert.equal(th.tabIndex, -1);
      assert.equal(th.attrs.scope, 'row');
      assert.ok(th.textContent.startsWith('第 13 段 · ' + start + ' – ' + end));
      assert.match(th.textContent, /校正后分段峰值.*窗内 2 次.*整段重复 1 行/);
      assert.deepEqual(counts.map(c => c.textContent), ['3', '2', '1']);
      const times = th.children.filter(c => c.tag === 'time');
      assert.deepEqual(times.map(t => t.textContent), [start, end]);
      assert.deepEqual(times.map(t => Date.parse(t.attrs.datetime)), [startMs + 720000, endMs]);
      assert.ok(times.every(t => t.attrs.datetime.endsWith('+08:00')));
      assert.match(get('caption').textContent, /UTC\+08:00.*不含终点/);
      get('previous').click();
    }
  }
});

test('缺时间轴时也不把错移 1 毫秒的跨年起点显示为元旦，保留校正分项', () => {
  const current = require('./stats.js');
  for (const skip of [undefined, 'trend-axis.js']) {
    const get = load(yearEndMinutes(), {
      ...current,
      summarize(...args) {
        const result = current.summarize(...args);
        result.sessions[0].minutes[12].startMs++;
        return result;
      }
    }, skip);
    get('correction-actions').children[0].click();
    const [th, ...counts] = get('minute-rows').children[0].children;
    assert.equal(th.focused, true);
    assert.match(th.textContent, /^第 13 段 · 时间待核对.*整段重复 1 行/);
    assert.ok(!th.children.some(c => c.tag === 'time'));
    assert.deepEqual(counts.map(c => +c.textContent), [3, 2, 1]);
    assert.equal(get('peak-at').textContent, '时间待核对');
    get('choices').children[1].click();
    get('jump').click();
    assert.match(get('minute-rows').textContent, /2027-12-31 .*2028-01-01/);
  }
});

test('行头使用两端的原生时间元素，同日终点省略日期，缺组件保留可核对的完整文本', () => {
  assert.match(css, /#minute-rows th \{[^}]*overflow-wrap: anywhere/);
  assert.match(css, /#minute-rows time \{[^}]*max-width: 100%/);
  assert.match(css, /@media \(max-width: 42rem\)[\s\S]*#minute-rows time \{ display: inline/);
  assert.match(css, /forced-colors: active[\s\S]*tbody th\[tabindex\]:focus/);
  const startMs = Date.UTC(2024, 1, 29, 15, 59);
  const sample = {
    spans: [{ id: 1, startMs, endMs: startMs + 60001 }],
    events: [0, 60000, 60000].map((d, i) => ({
      sessionId: 1, atMs: startMs + d, eventId: i ? 2 : 1, kind: 'sc'
    }))
  };
  for (const skip of [undefined, 'minute-range.js', 'trend-axis.js', 'peak-index.js', 'window-audit.js']) {
    const get = load(sample, undefined, skip);
    const [left, right] = get('minute-rows').children.map(row => row.children[0]);
    assert.equal(left.attrs.scope, 'row');
    assert.match(left.textContent, /2024-02-29 23:59:00 – 2024-03-01 00:00:00/);
    assert.equal(get('peak').textContent, '1 次');
    assert.equal(get('window-count').textContent, '1 次');
    get('correction-actions').children[0].click();
    assert.equal(right.focused, true);
    assert.equal(right.attrs['aria-label'], undefined);
    const times = right.children.filter(el => el.tag === 'time');
    if (skip === 'minute-range.js') {
      assert.equal(times.length, 0);
      assert.match(right.textContent, /2024-03-01 00:00:00 – 2024-03-01 00:00:00\.001/);
    } else {
      assert.match(right.textContent, /2024-03-01 00:00:00 – 00:00:00\.001/);
      assert.deepEqual(times.map(t => t.attrs.datetime), ['2024-03-01T00:00:00+08:00', '2024-03-01T00:00:00.001+08:00']);
      assert.ok(times.every(t => !t.hidden && t.tabIndex === undefined && !t.attrs['aria-hidden']));
    }
    assert.match(right.textContent, /整段重复 1 行/);
    get('net-only').click();
    assert.equal(get('minute-rows').children[1].children[0], right);
  }
});

test('上限 32 场和 10080 段，末段恰在元旦结束或从元旦开始，跨页定位只处理当前页', () => {
  const stats = require('./stats.js');
  const spans = Array.from({ length: 32 }, (_, i) => {
    const startMs = Date.UTC(2026, 11, 31, 10, 46) - (i < 16 ? 1 : 0);
    return { id: i + 1, startMs, endMs: startMs + 314 * 60000 + 1 };
  });
  const events = Array.from({ length: 50000 }, (_, i) => {
    const s = spans[i % 32];
    const n = Math.floor(i / 32);
    return { sessionId: s.id, eventId: 817200 + Math.min(5, Math.max(1, n)),
      atMs: n >= 1 && n <= 4 ? s.endMs - 1 : s.startMs, kind: 'chat' };
  });
  assert.throws(() => stats.summarize(spans, events.concat(events[0])), RangeError);
  let runs = 0;
  let reads = 0;
  const get = load({ spans: spans.slice().reverse(), events: events.reverse() }, {
    ...stats,
    summarize(...args) {
      const result = stats.summarize(...args);
      runs++;
      for (const s of result.sessions) {
        const distant = s.minutes[150];
        Object.defineProperty(s.minutes, 150, { get() { reads++; return distant; } });
        for (const key of ['events', 'note']) {
          Object.defineProperty(s, key, { enumerable: true, get() { assert.fail('不可读取附注或事件'); } });
        }
      }
      return result;
    }
  });
  assert.match(get('overview-title').textContent, /128 次互动.*10048 分 0\.032 秒/);
  assert.match(get('balance').textContent, /50000 行 = 计入 128 \+ 重复 49808 \+ 冲突 64/);
  get('opening-fixed').click();
  get('halves-details').open = true;
  for (let k = 0; k < 32; k++) {
    const i = k * 13 % 32;
    if (k % 3 === 0) get('choices').children[i].click();
    else rowButton(get, k % 3 === 1 ? 'opening' : 'halves', i).click();
    const before = reads;
    assert.equal(get('minute-rows').children.length, 12);
    assert.equal(get('peak').textContent, '3 次');
    assert.equal(get('window-count').textContent, '3 次');
    if (k % 2) get('jump').click();
    else get('window-parts').children[0].click();
    const rows = get('minute-rows').children;
    assert.equal(rows.length, 3);
    const th = rows[2].children[0];
    assert.equal(th.focused, true);
    const expected = i < 16 ? '2026-12-31 23:59:59.999 – 2027-01-01 00:00:00'
      : '2027-01-01 00:00:00 – 00:00:00.001';
    assert.ok(th.textContent.startsWith('第 315 段 · ' + expected));
    const times = th.children.filter(t => t.tag === 'time');
    const end = spans[i].endMs;
    assert.deepEqual(times.map(t => Date.parse(t.attrs.datetime)), [end - 1, end]);
    assert.deepEqual(rows[2].children.slice(1).map(c => +c.textContent), [4, 3, 1]);
    assert.doesNotMatch(JSON.stringify(rows), /81720|eventId|atMs|undefined/);
    get('net-only').click();
    get('opening-choices').children[k % 3].click();
    assert.equal(get('minute-rows').children, rows);
    const conflict = get('correction-actions').children[1];
    conflict.click();
    conflict.click();
    const again = get('minute-rows').children[2].children[0];
    assert.equal(again.focused, true);
    assert.equal(again.textContent, th.textContent);
    assert.equal(reads, before);
  }
  assert.ok(reads > 0);
  assert.equal(runs, 1);
});

function closeStarts() {
  const start = Date.UTC(2026, 11, 31, 15, 59);
  const spans = [start, start + 59999, Date.UTC(2027, 11, 31, 15, 59), start + 59999]
    .map((startMs, i) => ({ id: [1, 3, 4, 2][i], startMs, endMs: startMs + 780000 }));
  const events = spans.flatMap(({ id, startMs }) => Array.from({ length: id }, () => ({
    sessionId: id, eventId: 968817, atMs: startMs + (id - 1) * 60000, kind: 'chat'
  })));
  return { spans, events };
}

test('同分、同刻及跨年开场在三个入口均可核对，选中后按场次号独立归段和校正', () => {
  const get = load(closeStarts());
  get('opening-fixed').click();
  get('halves-details').open = true;
  const starts = ['2026-12-31 23:59:00', '2026-12-31 23:59:59.999', '2026-12-31 23:59:59.999', '2027-12-31 23:59:00'];
  assert.match(get('balance').textContent, /10 行 = 计入 4 \+ 重复 6/);
  assert.match(get('overview-title').textContent, /52 分 0 秒.*0\.08 次/);
  for (const i of [2, 1, 3, 0]) {
    const choice = get('choices').children[i];
    const opening = get('opening-rows').children[i].children[0];
    const halves = get('halves-rows').children[i].children[0];
    for (const entry of [choice, opening, halves]) {
      assert.ok(entry.textContent.includes(starts[i]));
      assert.equal(entry.textContent.includes('同刻开场 2 场'), i === 1 || i === 2);
      const button = entry === choice ? choice : entry.children[0];
      assert.ok(button.attrs['aria-label'].includes(starts[i] + ' UTC+08:00'));
      assert.ok(button.attrs['aria-label'].includes('场次 0' + (i + 1)));
      button.click();
      assert.equal(choice.attrs['aria-pressed'], 'true');
      assert.ok(get('period').textContent.startsWith(starts[i]));
      assert.ok(get('feedback').textContent.includes(starts[i]));
      assert.equal(get('count').textContent, '1 次');
      assert.equal(get('window-count').textContent, '1 次');
      assert.deepEqual(get('minute-rows').children[i].children.slice(1).map(c => +c.textContent), [i + 1, 1, i]);
      get('jump').click();
      assert.equal(get('minute-rows').children[i].children[0].focused, true);
    }
  }
});

test('时间元素与开场毫秒可逆，闰日、跨年、时间范围两端的短空场保留真实观察时长', () => {
  for (const startMs of [0, Date.UTC(2024, 1, 29, 15, 59, 59, 999), Date.UTC(2026, 11, 31, 16),
    Date.UTC(2100, 0, 1) - 1]) {
    const get = load({ spans: [{ id: 1, startMs, endMs: startMs + 1 }], events: [] });
    const choice = get('choices').children[0];
    const heading = get('opening-rows').children[0].children[0];
    for (const detail of [choice.children[0], heading.children[1]]) {
      const time = detail.children[0];
      assert.equal(time.tag, 'time');
      assert.match(time.attrs.datetime, /\+08:00$/);
      assert.equal(Date.parse(time.attrs.datetime), startMs);
      assert.equal(time.textContent, get('period').textContent.split(' – ')[0]);
      assert.equal(time.textContent.length, startMs % 1000 ? 23 : 19);
    }
    assert.match(choice.attrs['aria-label'], /观察 0 分 0\.001 秒/);
    assert.equal(get('peak').textContent, '无峰值');
    assert.equal(get('window-count').textContent, '无完整窗口');
  }
});

test('同刻场数含未纳入的短场，逐档改变分母不改变提示，晚一毫秒独立', () => {
  const spans = [1, 60000, 600000, 600000].map((duration, i) => {
    const startMs = i === 3 ? 2 : 1;
    return { id: i + 1, startMs, endMs: startMs + duration };
  });
  const get = load({ spans, events: [] });
  const choices = get('choices').children;
  const check = (heading, same) => {
    assert.equal(heading.textContent.includes('样本中同刻开场 3 场'), same);
    assert.equal(heading.children[0].attrs['aria-label'].includes('样本中同刻开场 3 场'), same);
  };
  for (const fixed of [false, true, false]) {
    if (get('opening-fixed').attrs['aria-pressed'] !== String(fixed)) get('opening-fixed').click();
    for (const [i, b] of get('opening-choices').children.entries()) {
      b.click();
      const n = i === 0 && !fixed ? 3 : 2;
      assert.ok(get('opening-summary').textContent.includes('纳入 ' + n + ' / 4 场'));
      get('opening-rows').children.forEach((row, index) => check(row.children[0], index < 3));
      if (fixed) {
        assert.equal(get('halves-rows').children.length, 2);
        get('halves-rows').children.forEach((row, index) => check(row.children[0], index === 0));
      }
      assert.equal(get('choices').children, choices);
    }
  }
});

test('缺开场索引仍有精确开场时间，缺横轴时开场播报和段号各自独立', () => {
  for (const skip of ['session-start.js', 'trend-axis.js', 'opening-panel.js']) {
    const get = load(closeStarts(), undefined, skip);
    const b = get('choices').children[1];
    b.click();
    assert.equal(get('review').hidden, false);
    const stamp = '2026-12-31 23:59:59.999';
    assert.ok(b.textContent.includes(stamp));
    assert.ok(get('feedback').textContent.includes(stamp));
    assert.equal(b.textContent.includes('同刻开场'), skip !== 'session-start.js');
    if (skip === 'trend-axis.js') {
      assert.match(get('feedback').textContent, /开场 .* UTC\+08:00。时间轴暂不可用/);
      assert.equal(chartLabels(get)[0].textContent, '#1');
    }
    if (skip === 'session-start.js') {
      get('opening-fixed').click();
      for (const id of ['opening-rows', 'halves-rows']) {
        const th = get(id).children[1].children[0];
        assert.ok(th.textContent.includes(stamp));
        assert.doesNotMatch(th.textContent, /同刻开场/);
        th.children[0].click();
        assert.equal(b.attrs['aria-pressed'], 'true');
      }
    }
    get('next').click();
    assert.equal(get('minute-rows').children.length, 1);
    get('jump').click();
    assert.equal(get('minute-rows').children[1].children[0].focused, true);
  }
});

test('入口的时区、换行和焦点关联齐全，仅显示合成场次摘要，不读附注或暴露事件号', () => {
  const current = require('./stats.js');
  const get = load(closeStarts(), {
    ...current,
    summarize(...args) {
      const result = current.summarize(...args);
      for (const s of result.sessions) Object.defineProperty(s, 'note', { get() { assert.fail('不读附注'); } });
      return result;
    }
  });
  assert.match(html, /开场时间 · UTC\+08:00/);
  assert.match(html, /id="panel" tabindex="-1" aria-labelledby="session-title" aria-describedby="period"/);
  assert.match(css, /\.session-start \{[^}]*white-space: normal; overflow-wrap: anywhere/);
  get('opening-fixed').click();
  get('net-only').click();
  get('next').click();
  for (const id of ['opening-rows', 'halves-rows']) {
    const heading = get(id).children[2].children[0];
    const [button, detail] = heading.children;
    assert.equal(detail.attrs['aria-hidden'], 'true');
    assert.ok(button.attrs['aria-label'].includes(detail.children[0].textContent));
    button.click();
    assert.equal(get('panel').focused, true);
    assert.match(get('range').textContent, /第 1–12 段/);
    assert.equal(get('net-only').attrs['aria-pressed'], 'true');
    assert.equal(get('opening-return').attrs.href, id === 'opening-rows' ? '#opening-panel' : '#opening-halves');
  }
  const fields = ['choices', 'opening-rows', 'halves-rows', 'feedback'].map(get);
  assert.doesNotMatch(JSON.stringify(fields), /968817|eventId|atMs|附注|undefined|NaN|Infinity/);
});

function rowButton(get, table, index) {
  return get(table + '-rows').children[index].children[0].children[0];
}

test('从变化表切到未入选的短场，返回开场表当前行，不再跳到没有本场的表', () => {
  const get = load();
  get('opening-fixed').click();
  get('halves-details').open = true;
  rowButton(get, 'halves', 1).click();
  const back = get('opening-return');
  assert.equal(back.attrs.href, '#opening-halves');
  get('choices').children[2].click();
  assert.equal(back.attrs.href, '#opening-panel');
  assert.equal(back.textContent, '返回开场对比');
  assert.match(get('opening-rows').children[2].textContent, /未纳入对比/);
  assert.equal(get('halves-rows').children.length, 2);
  assert.equal(rowButton(get, 'opening', 2).attrs['aria-current'], 'true');
  assert.ok(get('halves-rows').children.every((_, i) => rowButton(get, 'halves', i).attrs['aria-current'] !== 'true'));
  returnToRow(get, 'opening', 2);
  assert.equal(get('count').textContent, '0 次');
  assert.match(get('opening-summary').textContent, /纳入 2 \/ 3 场/);
});

function returnToRow(get, table, index) {
  const button = rowButton(get, table, index);
  button.focused = false;
  const back = get('opening-return');
  const target = table === 'halves' ? '#opening-halves' : '#opening-panel';
  assert.equal(back.attrs.href, target);
  let prevented = false;
  back.handlers.click({ button: 0, preventDefault() { prevented = true; } });
  assert.ok(prevented && button.focused);
}

function checkCurrent(get, table, expected) {
  const rows = get(table + '-rows').children;
  if (expected !== null) assert.ok(rows[expected]);
  rows.forEach((row, i) => {
    const button = rowButton(get, table, i);
    const marks = row.children[0].children.filter(el => el.className === 'current-session');
    assert.equal(marks.length, 1);
    assert.equal(marks[0].attrs['aria-hidden'], 'true');
    assert.equal(marks[0].textContent, i === expected ? '正在查看' : '');
    assert.equal(button.attrs['aria-current'], String(i === expected));
    assert.equal(button.attrs['aria-pressed'], undefined);
  });
}

test('同刻同均值按原场次关联，短一毫秒排除，恰好满档和多一毫秒均保留', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  const spans = [[9, 600000], [4, 599999], [1, 600001]].map(([id, length]) =>
    ({ id, startMs, endMs: startMs + length }));
  const get = load({ spans, events: [] });
  checkCurrent(get, 'opening', 0);
  get('choices').children[2].click();
  get('opening-fixed').click();
  get('halves-details').open = true;
  checkCurrent(get, 'opening', 2);
  checkCurrent(get, 'halves', 1);
  for (const [table, index, opening, halves] of [
    ['halves', 0, 0, 0], ['opening', 1, 1, null], ['opening', 2, 2, 1], ['halves', 1, 2, 1]
  ]) {
    rowButton(get, table, index).click();
    checkCurrent(get, 'opening', opening);
    checkCurrent(get, 'halves', halves);
    assert.equal(get('choices').children[opening].attrs['aria-pressed'], 'true');
    assert.match(get('period').textContent, /2026-12-31 23:59:59\.999/);
    assert.equal(get('count').textContent, '0 次');
    assert.match(get('opening-summary').textContent, /纳入 2 \/ 3 场.*0 次 \/ 10 分钟/);
    returnToRow(get, table, index);
  }
});

test('返回只移动焦点，保留跨页图表、单柱、明细、并列峰顺序和统计结果', () => {
  const get = load();
  get('opening-fixed').click();
  const details = get('halves-details');
  details.open = true;
  rowButton(get, 'halves', 1).click();
  get('net-only').click();
  get('jump').click();
  assert.match(get('range').textContent, /第 13–24 段/);
  assert.match(get('jump').textContent, /2\/2.*第 20 段/);
  const chart = get('chart').children[0];
  const minutes = get('minute-rows').children;
  get('minute-details').open = false;
  get('chart').scrollLeft = 36;
  details.open = false;
  const status = get('feedback').textContent;
  returnToRow(get, 'halves', 1);
  assert.equal(details.open, true);
  assert.equal(get('feedback').textContent, status);
  assert.equal(get('chart').children[0], chart);
  assert.equal(get('chart').scrollLeft, 36);
  assert.equal(get('minute-rows').children, minutes);
  assert.equal(get('minute-details').open, false);
  assert.equal(get('net-only').attrs['aria-pressed'], 'true');
  get('jump').click();
  assert.equal(minutes[7].children[0].focused, true);
  assert.match(get('feedback').textContent, /第 2 处.*第 20 段/);
});

test('反复换档只聚焦新行，取消固定清空变化表标记，重新固定时复用按钮并跟随侧栏', () => {
  const get = load();
  const lock = get('opening-fixed');
  lock.click();
  const changes = get('halves-rows').children;
  rowButton(get, 'halves', 1).click();
  for (let i = 0; i < 15; i++) {
    const old = rowButton(get, 'opening', 1);
    old.focused = false;
    get('opening-choices').children[i % 3].click();
    assert.notEqual(rowButton(get, 'opening', 1), old);
    checkCurrent(get, 'opening', 1);
    checkCurrent(get, 'halves', 1);
    returnToRow(get, 'halves', 1);
    lock.click();
    checkCurrent(get, 'halves', null);
    returnToRow(get, 'opening', 1);
    assert.equal(old.focused, false);
    get('choices').children[0].click();
    lock.click();
    assert.equal(get('halves-rows').children, changes);
    checkCurrent(get, 'halves', 0);
    get('halves-details').open = true;
    rowButton(get, 'halves', 1).click();
  }
});

test('原峰重算产生视图副本后，继续使用原对象关联两表，标记不受空场与重放影响', () => {
  const stats = require('./stats.js');
  const get = load(undefined, {
    ...stats,
    summarize(...args) {
      const result = stats.summarize(...args);
      for (const s of result.sessions) delete s.rawPeak;
      return result;
    }
  });
  get('opening-fixed').click();
  for (const i of [1, 2, 0]) {
    get('choices').children[i].click();
    checkCurrent(get, 'opening', i);
    checkCurrent(get, 'halves', i === 2 ? null : i);
    returnToRow(get, 'opening', i);
  }
  assert.match(get('finding').textContent, /已按分钟表重算/);
  assert.match(get('balance').textContent, /计入 227 .*重复 18 .*冲突 2/);
  assert.equal(get('peak').textContent, '18 次');
  assert.equal(get('window-count').textContent, '30 次');
});

test('缺定位脚本保留分区返回与校正，缺变化组件只标记已有行，缺开场组件仍可正常选场', () => {
  const fallback = load(undefined, undefined, 'session-position.js');
  fallback('opening-fixed').click();
  rowButton(fallback, 'halves', 1).click();
  const back = fallback('opening-return');
  assert.equal(back.attrs.href, '#opening-halves');
  assert.equal(back.handlers.click, undefined);
  fallback('choices').children[2].click();
  assert.equal(back.attrs.href, '#opening-panel');
  assert.equal(fallback('count').textContent, '0 次');
  assert.doesNotMatch(fallback('opening-rows').textContent, /正在查看/);
  for (const skip of ['opening-halves.js', 'fixed-opening.js', 'session-start.js', 'opening-panel.js']) {
    const get = load(undefined, undefined, skip);
    if (!get('opening-fixed').hidden) get('opening-fixed').click();
    get('choices').children[1].click();
    assert.equal(get('window-count').textContent, '17 次');
    if (skip === 'opening-panel.js') {
      assert.equal(get('opening-return').hidden, true);
    } else {
      checkCurrent(get, 'opening', 1);
      returnToRow(get, 'opening', 1);
    }
  }
});

test('返回短场时按钮说明指向排除原因，跨档纳入后不再读旧原因，标记不依赖颜色', () => {
  const spans = [1, 59999, 60000, 299999, 300000, 599999, 600000].map((endMs, i) => ({
    id: 1000000 - i, startMs: 0, endMs
  }));
  const get = load({ spans: spans.slice().reverse(), events: [] });
  for (const fixed of [false, true, false]) {
    if (get('opening-fixed').attrs['aria-pressed'] !== String(fixed)) get('opening-fixed').click();
    for (const [i, choice] of get('opening-choices').children.entries()) {
      choice.click();
      const minutes = fixed ? 10 : [1, 5, 10][i];
      const ids = new Set();
      for (const [index, span] of spans.slice().reverse().entries()) {
        const button = rowButton(get, 'opening', index);
        const reason = button.getAttribute('aria-describedby');
        if (span.endMs >= minutes * 60000) {
          assert.equal(reason, null);
          continue;
        }
        const cell = get('opening-rows').children[index].children[1];
        assert.ok(reason && !ids.has(reason));
        assert.equal(cell.getAttribute('id'), reason);
        assert.ok(cell.textContent.includes(minutes + ' 分钟，未纳入对比'));
        ids.add(reason);
      }
    }
  }
  assert.match(get('opening-caption').textContent, /正在查看.*纳入/);
  assert.match(css, /\.current-session:not\(:empty\)/);
  assert.match(css, /forced-colors: active[\s\S]*button\[aria-current="true"\] \{ border: 3px double Highlight/);
});

test('保留组合键、次键和分区锚点后备，按钮失效时不吞掉原生返回', () => {
  const get = load();
  get('opening-fixed').click();
  const details = get('halves-details');
  details.open = true;
  const button = rowButton(get, 'halves', 0);
  button.click();
  details.open = false;
  const back = get('opening-return');
  const activate = event => back.handlers.click({ ...event, preventDefault() { assert.fail('应保留原生行为'); } });
  for (const key of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'defaultPrevented']) activate({ [key]: true });
  activate({ button: 1 });
  activate({ button: 2 });
  assert.equal(details.open, false);
  assert.equal(button.focused, undefined);
  button.isConnected = false;
  activate({});
  assert.equal(details.open, false);
  button.isConnected = true;
  returnToRow(get, 'halves', 0);
});

test('32 场同刻开场共 50000 行，三种选场入口返回时保留末段并列峰，不重算或显示事件号', () => {
  const stats = require('./stats.js');
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  const endMs = startMs + 315 * 60000;
  const spans = Array.from({ length: 32 }, (_, i) => ({ id: 32 - i, startMs, endMs }));
  // 每场首尾各一次，重放都在最后一毫秒。跨场复用编号，首尾两段校正后并列。
  const events = Array.from({ length: 50000 }, (_, i) => ({
    sessionId: i % 32 + 1, eventId: i < 32 ? 992003 : 992004,
    atMs: i < 32 ? startMs : endMs - 1, kind: 'chat'
  }));
  let calls = 0;
  const get = load({ spans, events }, {
    ...stats,
    summarize(...args) {
      calls++;
      const result = stats.summarize(...args);
      for (const s of result.sessions) Object.defineProperty(s, 'note', { get() { assert.fail('不读附注'); } });
      return result;
    }
  });
  assert.match(get('overview-title').textContent, /64 次互动.*10080 分 0 秒/);
  assert.match(get('balance').textContent, /50000 行 = 计入 64 \+ 重复 49936/);
  get('opening-fixed').click();
  get('halves-details').open = true;
  get('net-only').click();
  for (let i = 0; i < 32; i++) {
    const index = i * 13 % 32;
    const source = ['choices', 'opening', 'halves'][i % 3];
    if (source === 'choices') get('choices').children[index].click();
    else rowButton(get, source, index).click();
    get('opening-choices').children[i % 3].click();
    get('jump').click();
    get('jump').click();
    const last = get('minute-rows').children.at(-1);
    assert.equal(last.children[0].focused, true);
    assert.match(last.textContent, /第 315 段/);
    const raw = index < 16 ? 1562 : 1561;
    assert.deepEqual(last.children.slice(1).map(c => +c.textContent), [raw, 1, raw - 1]);
    returnToRow(get, source === 'halves' ? 'halves' : 'opening', index);
    assert.equal(get('minute-rows').children.at(-1), last);
    for (const table of ['opening', 'halves']) checkCurrent(get, table, index);
    assert.equal(get('session-title').textContent, '场次 ' + String(index + 1).padStart(2, '0') + ' · 互动概览');
    assert.equal(get('peak').textContent, '1 次');
    assert.equal(get('window-count').textContent, '1 次');
  }
  assert.equal(calls, 1);
  const fields = ['opening-rows', 'halves-rows', 'choices', 'feedback', 'opening-return'].map(get);
  assert.doesNotMatch(JSON.stringify(fields), /99200[34]|eventId|atMs|附注|undefined|NaN|Infinity/);
});

function tailSample(tail) {
  const startMs = Date.UTC(2026, 11, 31, 15, 48);
  const spans = [{ id: 1, startMs, endMs: startMs + 720000 + tail }];
  const events = [0, 1, 720000, 720000, 720000, 720000, 720000].map((offset, i) => ({
    sessionId: 1, eventId: Math.min(5, i + 1), atMs: startMs + offset, kind: 'chat'
  }));
  return { spans, events };
}

test('首页直接区分次日第 13 段的 1 毫秒、59999 毫秒和完整分钟，保留两种原峰值', () => {
  for (const ms of [1, 59999, 60000]) {
    const get = load(tailSample(ms));
    assert.match(get('range').textContent, /第 1–12 段/);
    assert.equal(get('peak').textContent, '3 次');
    assert.equal(get('peak-at').textContent, '00:00');
    assert.equal(get('window-count').textContent, '3 次');
    assert.equal(get('count').textContent, '5 次');
    assert.equal(get('peak-span').textContent, '第 13 段 · 段长 ' + ms / 1000 + ' 秒');
    const note = get('peak-tail');
    assert.equal(note.hidden, ms === 60000);
    if (ms === 60000) {
      assert.equal(note.textContent, '');
      continue;
    }
    assert.ok(note.textContent.includes('第 13 段仅 ' + ms / 1000 + ' 秒'));
    assert.match(note.textContent, /校正前 5 行（最高）.*校正后 3 次（最高）/);
    assert.match(note.textContent, /12 个完整固定段.*校正后峰值 2 次.*第 1 段/);
    assert.ok(get('feedback').textContent.includes(note.textContent));
    get('jump').click();
    assert.equal(get('minute-rows').children[0].children[0].focused, true);
    assert.match(get('feedback').textContent, /校正前 5 行，计入 3 次，排除 2 行/);
  }
});

test('首屏已经包含尾段时选场状态只报一次实长，连续窗口与固定段各自核对', () => {
  const spans = [{ id: 1, startMs: 0, endMs: 60001 }];
  const events = [59999, 60000].map((atMs, i) => ({ sessionId: 1, eventId: i + 1, atMs, kind: 'chat' }));
  const get = load({ spans, events });
  const note = get('peak-tail').textContent;
  assert.equal((get('feedback').textContent.match(/第 2 段仅 0\.001 秒/g) || []).length, 1);
  assert.ok(get('feedback').textContent.includes(note));
  assert.match(note, /校正前 1 行（并列最高），校正后 1 次（并列最高）。只看 1 个完整固定段，校正后峰值 1 次（第 1 段）/);
  assert.match(get('trend-period').textContent, /第 2 段仅 0\.001 秒，按实际次数显示/);
  assert.equal(get('window-count').textContent, '2 次');
  assert.equal(get('peak').textContent, '1 次');
  assert.equal(get('peak-at').textContent, '08:00');
  assert.equal(get('peak-span').textContent, '最早第 1 段 · 段长 60 秒');
  for (let i = 0; i < 4; i++) {
    get('jump').click();
    assert.ok(get('feedback').textContent.includes('第 ' + (i % 2 + 1) + ' 段'));
    assert.equal(get('peak-tail').textContent, note);
    assert.equal(get('peak-span').textContent, '最早第 1 段 · 段长 60 秒');
    assert.equal(get('peak-at').textContent, '08:00');
  }
});

test('同刻重叠场次切换，区分只在校正前达峰、只在校正后达峰、全冲突和无提示', () => {
  const spans = [1, 2, 3, 4, 5].map(id => ({ id, startMs: 0, endMs: 60001 }));
  const lines = [
    [[1, 0], [2, 1], [3, 60000], [3, 60000], [3, 60000]],
    [[1, 0], [1, 0], [1, 0], [2, 60000], [3, 60000]],
    [[1, 60000], [1, 60000, 'sc']],
    [[1, 0], [2, 1], [3, 60000]],
    []
  ];
  const events = lines.flatMap((rows, i) => rows.map(([eventId, atMs, kind = 'chat']) => ({
    sessionId: i + 1, eventId, atMs, kind
  })));
  const get = load({ spans: spans.reverse(), events: events.reverse() });
  const expected = [
    /校正前 3 行（最高），校正后 1 次。.*校正后峰值 2 次（第 1 段）/,
    /校正前 2 行，校正后 2 次（最高）。.*校正后峰值 1 次（第 1 段）/,
    /校正前 2 行（最高），校正后 0 次。.*校正后无峰值/,
    /^$/, /^$/
  ];
  assert.match(get('balance').textContent, /15 行 = 计入 9 \+ 重复 4 \+ 冲突 2/);
  assert.match(get('overview-title').textContent, /5 分 0\.005 秒/);
  for (let i = 0; i < 20; i++) {
    const index = i * 3 % 5;
    if (i % 2) get('choices').children[index].click();
    else rowButton(get, 'opening', index).click();
    const note = get('peak-tail');
    assert.match(note.textContent, expected[index]);
    assert.equal(note.hidden, index >= 3);
    assert.equal(get('feedback').textContent.includes('完整固定段'), index < 3);
    assert.equal(get('peak-at').textContent, ['08:00', '08:01', '—', '08:00', '—'][index]);
    assert.equal(get('window-count').textContent, ['2 次', '2 次', '无峰值', '2 次', '无峰值'][index]);
  }
});

test('说明关联到固定峰值，缺组件、时间错位和分母不符时暂停对照，保留可核对的连续峰', () => {
  assert.match(html, /id="peak" aria-describedby="peak-tail"/);
  assert.match(html, /id="peak-tail" hidden/);
  assert.match(html, /完整固定段对照.*按整场排除重复和冲突/);
  assert.match(css, /#peak-tail \{[^}]*overflow-wrap: anywhere/);
  assert.match(css, /forced-colors: active[\s\S]*#peak-tail \{ border-color: CanvasText/);
  const current = require('./stats.js');
  const sample = tailSample(1);
  function edited(edit) {
    return load(sample, {
      ...current,
      summarize(...args) {
        const result = current.summarize(...args);
        edit(result.sessions[0]);
        return result;
      }
    });
  }
  for (const get of [
    load(sample, null, 'peak-tail.js'), load(sample, null, 'peak-comparison.js'),
    edited(s => { s.minutes[12].endMs++; }), edited(s => { s.peak.ties++; }),
    edited(s => { s.stats.durationMs++; }), edited(s => { s.minutes[1].count++; })
  ]) {
    const note = get('peak-tail');
    assert.equal(get('review').hidden, false);
    assert.match(note.textContent, /待核对/);
    assert.doesNotMatch(note.textContent, /最高|完整固定段|NaN|undefined/);
    assert.ok(get('feedback').textContent.includes(note.textContent));
    assert.equal(get('window-count').textContent, '3 次');
    get('next').click();
    assert.match(get('range').textContent, /第 13–13 段/);
  }
  for (const get of [
    edited(s => { delete s.rawPeak; }), edited(s => { s.rawPeak.index = 0; }),
    load(sample, null, 'peak-index.js'), load(sample, null, 'trend-axis.js')
  ]) {
    assert.match(get('peak-tail').textContent, /校正前 5 行（最高）.*校正后峰值 2 次/);
  }
});

test('接近 48 小时的跨年尾峰，返回与重绘不重扫分钟或重算校正，不暴露事件号', () => {
  const stats = require('./stats.js');
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  const endMs = startMs + 2879 * 60000 + 1;
  const spans = [{ id: 1, startMs, endMs }];
  const events = [startMs, endMs - 1, endMs - 1, endMs - 1].map((atMs, i) => ({
    sessionId: 1, eventId: 893210 + Math.min(i, 2), atMs, kind: 'chat'
  }));
  let calls = 0;
  let reads = 0;
  const get = load({ spans, events }, {
    ...stats,
    summarize(...args) {
      calls++;
      const result = stats.summarize(...args);
      const s = result.sessions[0];
      const distant = s.minutes[1400];
      Object.defineProperty(s, 'note', { get() { assert.fail('不读附注'); } });
      Object.defineProperty(s.minutes, 1400, { get() { reads++; return distant; } });
      return result;
    }
  });
  const note = get('peak-tail').textContent;
  assert.match(note, /第 2880 段仅 0\.001 秒.*校正后 2 次（最高）.*2879 个完整固定段，校正后峰值 1 次/);
  assert.ok(reads > 0);
  assert.doesNotMatch(get('feedback').textContent + note, /89321[012]|eventId|atMs|附注/);
  get('opening-fixed').click();
  reads = 0;
  get('jump').click();
  const last = get('minute-rows').children[11];
  assert.equal(last.children[0].focused, true);
  assert.deepEqual(last.children.slice(1).map(c => +c.textContent), [3, 2, 1]);
  for (let i = 0; i < 12; i++) {
    get('net-only').click();
    get('opening-choices').children[i % 3].click();
    returnToRow(get, 'opening', 0);
    assert.equal(get('minute-rows').children[11], last);
    assert.equal(get('peak-tail').textContent, note);
  }
  get('previous').click();
  get('next').click();
  assert.match(get('feedback').textContent, /第 2880 段仅 0\.001 秒/);
  assert.equal(calls, 1);
  assert.equal(reads, 0);
});

test('概览列出核实后的首峰段号和段长，切到空场或未核实的时间不遗留旧值', () => {
  const get = load();
  for (const i of [0, 1, 2, 0]) {
    get('choices').children[i].click();
    assert.equal(get('peak-span').textContent, ['第 9 段 · 段长 60 秒', '最早第 14 段 · 段长 60 秒', ''][i]);
    assert.equal(get('peak-span').hidden, i === 2);
    assert.equal(get('peak-tail').hidden, true);
  }
  const stats = require('./stats.js');
  const broken = load(tailSample(1), {
    ...stats,
    summarize(...args) {
      const result = stats.summarize(...args);
      result.sessions[0].minutes[12].startMs++;
      return result;
    }
  });
  assert.equal(broken('peak-span').hidden, true);
  assert.equal(broken('peak-span').textContent, '');
  assert.equal(broken('peak-at').textContent, '时间待核对');
});

test('首场核对、UTC+08:00 跨日、30 秒尾段与峰值修正', () => {
  const get = load();
  assert.equal(get('review').hidden, false);
  assert.equal(get('notice').hidden, true);
  assert.match(get('overview-title').textContent, /3 场合计 · 227 次互动.*41 分 30 秒.*5\.47 次/);
  assert.equal(get('balance').textContent, '输入 250 行 = 计入 227 + 重复 18 + 冲突 2 + 场外 1 + 无效 1 + 无归属 1');
  assert.equal(get('count').textContent, '96 次');
  assert.equal(get('rate').textContent, '8.35 次');
  assert.equal(get('peak-at').textContent, '00:04');
  assert.match(get('finding').textContent, /23:57（24 行）.*00:04（18 次）/);
  assert.match(get('finding').textContent, /第 2 段.*计入 6 次，排除 18 行/);
  assert.ok(get('feedback').textContent.includes(get('finding').textContent));
  assert.match(get('period').textContent, /2026-06-12 23:56:00 – 2026-06-13 00:07:30/);
  const rows = get('minute-rows').children;
  assert.equal(rows.length, 12);
  assert.deepEqual(rows[1].children.slice(1).map(cell => cell.textContent), ['24', '6', '18']);
  assert.match(rows[3].children[0].textContent, /2026-06-12 23:59:00 – 2026-06-13 00:00:00/);
  assert.equal(rows[8].className, 'maximum');
  assert.match(rows[11].children[0].textContent, /00:07:00 – 00:07:30/);
  assert.ok(rows.every(r => r.children[0].attrs.scope === 'row'));
  assert.equal(get('choices').children[0].attrs['aria-pressed'], 'true');
});

// 两例的原峰、最早校正后峰、并列数和整场排除量均相同，只有逐段核对能看出交集不同。
function peakPair(counts) {
  const startMs = Date.UTC(2026, 11, 31, 15, 58, 33, 987);
  const spans = [{ id: 1, startMs, endMs: startMs + 180001 }];
  const events = [8, 6, 8, 6].flatMap((raw, index) => Array.from({ length: raw }, (_, j) => ({
    sessionId: 1, eventId: index * 10 + 1 + j % counts[index], atMs: startMs + 60000 * index, kind: 'chat'
  })));
  return { spans, events };
}

test('跨年同摘要样本区分原峰保留一段与零段，正确区分行与次', () => {
  for (const [counts, shared] of [[[1, 6, 6, 2], 1], [[1, 6, 2, 6], 0]]) {
    const get = load(peakPair(counts));
    const finding = get('finding').textContent;
    assert.match(get('balance').textContent, /28 行 = 计入 15 \+ 重复 13/);
    assert.match(finding, /12-31 23:58:33\.987（8 行，2 段并列.*12-31 23:59:33\.987（6 次，2 段并列/);
    assert.match(finding, /第 1 段.*计入 1 次，排除 7 行/);
    assert.ok(finding.includes('原峰 2 段中有 ' + shared + ' 段仍为峰值'));
    assert.ok(get('feedback').textContent.includes(finding));
    assert.doesNotMatch(get('feedback').textContent, /8 次/);
    const rows = get('minute-rows').children;
    assert.deepEqual(rows.map(row => row.children[0].textContent.includes('校正前峰值')), [true, false, true, false]);
    assert.deepEqual(rows.map(row => row.className === 'maximum'), counts.map(n => n === 6));
    get('jump').click();
    get('jump').click();
    assert.equal(rows[shared ? 2 : 3].children[0].focused, true);
    assert.equal(get('finding').textContent, finding);
  }
});

function editedPeakSample(edit, skipScript) {
  const current = require('./stats.js');
  return load(peakPair([1, 6, 6, 2]), {
    ...current,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      edit(result.sessions[0]);
      return result;
    }
  }, skipScript);
}

test('原峰缺失、下标、行数或并列数错误时，图表、状态和原因解释共用核实结果', () => {
  for (const edit of [
    s => { delete s.rawPeak; }, s => { s.rawPeak = null; }, s => { s.rawPeak.index = 99; },
    s => { s.rawPeak.index = 2; }, s => { s.rawPeak.count = 1; }, s => { s.rawPeak.ties = 1; }
  ]) {
    const get = editedPeakSample(edit);
    assert.equal(get('review').hidden, false);
    const bars = get('chart').children[0].children.filter(el => el.attrs.class === 'raw-bar');
    assert.deepEqual(bars.map(b => +b.attrs.height), [144, 108, 144, 108]);
    assert.match(get('finding').textContent, /8 行，2 段并列.*已按分钟表重算.*原峰 2 段中有 1 段/);
    assert.ok(get('feedback').textContent.includes(get('finding').textContent));
    assert.match(get('correction-summary').textContent, /第 1 段.*2 段并列.*8 行校正为 1 次.*重复 7 行/);
    get('correction-actions').children[0].click();
    assert.match(get('feedback').textContent, /第 1 段.*重复 7 行/);
    get('jump').click();
    assert.equal(get('minute-rows').children[1].children[0].focused, true);
  }
});

test('原峰损坏叠加缺组件或时间错位时，保留同尺度趋势和原因定位，不猜测峰段', () => {
  for (const skip of [undefined, 'peak-comparison.js']) {
    for (const damage of [
      s => { delete s.rawPeak; }, s => { s.rawPeak.count = 1; },
      s => { s.rawPeak.index = 2; }, s => { s.rawPeak.ties = 1; }
    ]) {
      const get = editedPeakSample(s => {
        damage(s);
        if (!skip) s.minutes[3].endMs++;
      }, skip);
      assert.equal(get('review').hidden, false);
      assert.equal(get('count').textContent, '15 次');
      assert.equal(get('minute-rows').children.length, 4);
      assert.match(get('finding').textContent, /校正前峰值待核对/);
      assert.doesNotMatch(get('finding').textContent, /原峰|仍为峰值|本场没有/);
      assert.match(get('correction-summary').textContent, /校正前峰值待核对/);
      assert.equal(get('chart').children[0].children.find(el => el.attrs.class === 'raw-bar').attrs.height, '144');
      get('correction-actions').children[0].click();
      assert.match(get('feedback').textContent, /第 1 段.*重复 7 行/);
    }
  }
});

test('缺少对照组件仍可查看正确单位和原有校正后循环定位', () => {
  const get = load(undefined, undefined, 'peak-comparison.js');
  assert.match(get('finding').textContent, /24 行.*18 次/);
  assert.doesNotMatch(get('finding').textContent, /仍为峰值|原峰|重算/);
  assert.match(get('correction-summary').textContent, /24 行校正为 6 次/);
  get('choices').children[1].click();
  get('jump').click();
  get('jump').click();
  assert.match(get('feedback').textContent, /第 20 段.*计入 15 次/);
});

test('跨页冲突使首个原峰计零，1 毫秒尾段仍达峰，翻页和定位不改变整场交集', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 48, 0, 999);
  const e = (eventId, t) => ({ sessionId: 1, eventId, atMs: startMs + t, kind: 'gift' });
  const get = load({
    spans: [{ id: 1, startMs, endMs: startMs + 720001 }],
    events: [e(1, 0), e(1, 0), e(1, 720000), e(2, 720000), e(2, 720001)]
  });
  const note = get('finding').textContent;
  assert.match(note, /12-31 23:48:00\.999（2 行.*01-01 00:00:00\.999（1 次）/);
  assert.match(note, /第 1 段计入 0 次，排除 2 行。原峰 2 段中有 1 段仍为峰值/);
  const first = () => get('minute-rows').children[0].children[0];
  assert.match(first().textContent, /第 1 段.*校正前峰值.*冲突 2 行/);
  assert.doesNotMatch(first().textContent, /校正后分段峰值/);
  get('next').click();
  assert.ok(get('feedback').textContent.includes(note));
  assert.match(first().textContent, /第 13 段.*校正后分段峰值.*校正前峰值.*冲突 1 行/);
  get('previous').click();
  get('jump').click();
  assert.equal(first().focused, true);
  assert.match(get('feedback').textContent, /第 13 段仅 0\.001 秒.*校正前 2 行，计入 1 次，排除 1 行/);
  get('correction-actions').children[0].click();
  assert.match(get('feedback').textContent, /第 1 段.*冲突 2 行/);
  assert.equal(get('finding').textContent, note);
});

test('单峰保留、全冲突、空场反复切换，清除旧提示并区分零次与无分母', () => {
  const row = { sessionId: 1, eventId: 1, atMs: 0, kind: 'chat' };
  const get = load({
    spans: [1, 2, 3].map(id => ({ id, startMs: 0, endMs: 1 })),
    events: [row, row, { ...row, sessionId: 2 }, { ...row, sessionId: 2, kind: 'gift' }]
  });
  const note = get('finding');
  for (let i = 0; i < 24; i++) {
    const choice = i % 3;
    get('choices').children[choice].click();
    assert.equal(note.children.length, choice === 2 ? 0 : 1);
    assert.ok(get('feedback').textContent.includes(note.textContent));
    assert.doesNotMatch(note.textContent, /NaN|Infinity|undefined|0 段中|%/);
    if (!choice) assert.match(note.textContent, /2 行.*1 次.*计入 1 次，排除 1 行，仍为峰值/);
    if (choice === 1) assert.match(note.textContent, /2 行.*校正后无峰值.*计入 0 次，排除 2 行，不再是峰值/);
    if (choice === 2) {
      assert.match(note.textContent, /观察时长仍计入合计分母/);
      assert.doesNotMatch(note.textContent + get('minute-rows').textContent, /原峰|校正前峰值|仍为峰值/);
    }
  }
});

test('图例与表头有单位，原峰提示可读且不输出附加信息，不依赖校正原因组件', () => {
  assert.match(html, /class="before"><\/i>校正前（行）[\s\S]*class="after"><\/i>校正后（次）/);
  assert.match(html, /<th scope="col">校正前（行）<\/th><th scope="col">校正后（次）<\/th><th scope="col">排除（行）<\/th>/);
  assert.match(html, /以全部原峰段数为分母/);
  assert.match(css, /#finding strong \{[^}]*overflow-wrap: anywhere/);
  const get = editedPeakSample(s => {
    s.rawPeak.index = 917361;
    s.minutes[0].note = '合成附注';
    s.rawPeak.note = '合成附注';
  }, 'correction-panel.js');
  assert.equal(get('finding').children[0].tag, 'strong');
  assert.match(get('finding').textContent, /按分钟表重算.*原峰 2 段中有 1 段/);
  const rendered = ['finding', 'feedback', 'minute-rows', 'caption', 'chart'].map(get);
  assert.doesNotMatch(JSON.stringify(rendered), /91736[12]|合成附注|eventId|atMs|undefined|NaN/);
});

test('首尾翻页、同页两处并列依次聚焦、回环与切场复位', () => {
  const get = load();
  const [a, b, c] = get('choices').children;
  b.click();
  assert.equal(b.attrs['aria-controls'], 'panel');
  assert.equal(a.attrs['aria-pressed'], 'false');
  assert.equal(b.attrs['aria-pressed'], 'true');
  assert.equal(get('previous').attrs['aria-disabled'], 'true');
  get('previous').click();
  assert.match(get('range').textContent, /第 1–12 段，共 24 段/);
  assert.equal(get('jump').attrs['aria-disabled'], 'false');
  get('minute-details').open = false;
  get('jump').click();
  assert.equal(get('minute-details').open, true);
  const rows = get('minute-rows').children;
  assert.equal(rows[1].children[0].focused, true);
  assert.match(rows[1].children[0].textContent, /分段峰值 1\/2/);
  assert.match(rows[7].children[0].textContent, /分段峰值 2\/2/);
  assert.match(get('feedback').textContent, /场次 02.*第 13–24 段.*2 段并列/);
  assert.equal(get('peak-at').textContent, '18:43');
  assert.equal(get('minute-rows').children.filter(r => r.className === 'maximum').length, 2);
  assert.equal(get('next').attrs['aria-disabled'], 'true');
  const chart = get('chart').children[0];
  assert.equal(get('jump').attrs['aria-disabled'], 'false');
  assert.match(get('jump').textContent, /2\/2.*第 20 段/);
  get('jump').click();
  assert.equal(rows[7].children[0].focused, true);
  assert.match(get('feedback').textContent, /第 20 段.*18:49:00.*15 次/);
  assert.match(get('jump').textContent, /1\/2.*第 14 段/);
  assert.equal(get('peak-at').textContent, '18:43');
  get('next').click();
  assert.equal(get('chart').children[0], chart, '同页定位和末页向后不应重绘图表');
  assert.equal(get('minute-rows').children, rows);
  assert.match(get('caption').textContent, /第 13–24 段/);
  get('previous').click();
  assert.match(get('caption').textContent, /第 1–12 段/);
  get('next').click();
  c.click();
  assert.equal(get('peak').textContent, '无峰值');
  assert.equal(get('peak-at').textContent, '—');
  assert.equal(get('rate').textContent, '0.00 次');
  assert.equal(get('jump').attrs['aria-disabled'], 'true');
  get('jump').click();
  assert.equal(get('minute-rows').children.length, 6);
  assert.ok(get('minute-rows').children.every(r => !r.className));
  a.click();
  assert.equal(a, get('choices').children[0]);
  assert.equal(get('peak-at').textContent, '00:04');
});

// 修前反例。首页就有首峰，其他并列峰分散在后续页，校正前最高的第 2 段不应入选。
function scatteredPeaks(segments, duration) {
  const startMs = Date.UTC(2026, 11, 31, 15, 48, 33, 987);
  const spans = [{ id: 1, startMs, endMs: startMs + duration }];
  const events = [];
  const entry = (n, eventId) => ({ sessionId: 1, eventId, atMs: startMs + (n - 1) * 60000, kind: 'chat' });
  for (const n of segments) {
    for (let i = 0; i < 3; i++) events.push(entry(n, events.length + 1));
  }
  for (let i = 0; i < 8; i++) events.push(entry(2, 956718));
  events.push(entry(13, 500), entry(segments[segments.length - 1], 500));
  return { spans, events };
}

test('跨年三页四处并列按校正后次序循环，毫秒起点、尾长、行数与焦点逐一吻合', () => {
  const get = load(scatteredPeaks([3, 12, 13, 25], 1440001));
  const jump = get('jump');
  assert.equal(get('count').textContent, '13 次');
  assert.equal(get('rate').textContent, '0.54 次');
  assert.match(get('balance').textContent, /输入 22 行 = 计入 13 \+ 重复 7 \+ 冲突 2/);
  assert.equal(get('minute-rows').children[1].className, undefined);
  const peaks = [
    [3, '2026-12-31 23:50:33.987', 3],
    [12, '2026-12-31 23:59:33.987', 3],
    [13, '2027-01-01 00:00:33.987', 4],
    [25, '2027-01-01 00:12:33.987', 4]
  ];
  for (let i = 0; i < 9; i++) {
    const [n, stamp, raw] = peaks[i % 4];
    const pos = (n - 1) % 12;
    assert.equal(jump.textContent, '定位峰值 ' + (i % 4 + 1) + '/4 · 第 ' + n + ' 段');
    get('minute-details').open = false;
    for (const row of get('minute-rows').children) row.children[0].focused = false;
    jump.click();
    const rows = get('minute-rows').children;
    const [th, ...cells] = rows[pos].children;
    assert.equal(get('minute-details').open, true);
    assert.equal(rows.filter(row => row.children[0].focused).length, 1);
    assert.equal(th.focused, true);
    assert.equal(th.tabIndex, -1);
    assert.equal(th.attrs.scope, 'row');
    assert.ok(th.textContent.startsWith('第 ' + n + ' 段 · ' + stamp));
    assert.ok(th.textContent.includes('分段峰值 ' + (i % 4 + 1) + '/4'));
    assert.deepEqual(cells.map(cell => +cell.textContent), [raw, 3, raw - 3]);
    assert.equal(chartLabels(get)[pos].textContent, stamp.slice(11));
    const status = get('feedback').textContent;
    assert.ok(status.includes('4 段并列，第 ' + (i % 4 + 1) + ' 处，第 ' + n + ' 段'));
    assert.ok(status.includes(stamp + ' UTC+08:00，校正前 ' + raw + ' 行，计入 3 次，排除 ' + (raw - 3) + ' 行'));
    assert.equal(status.includes('仅 0.001 秒'), n === 25);
    assert.equal(get('peak-at').textContent, '23:50:33.987');
    assert.equal(get('window-count').textContent, '3 次');
    assert.equal(get('jump'), jump);
  }
});

test('翻页、连续窗、校正原因和开场换档不抢占下一个峰，重新选场恢复首峰', () => {
  const get = load(scatteredPeaks([3, 12, 13, 25], 1440001));
  const jump = get('jump');
  jump.click();
  get('next').click();
  get('next').click();
  get('previous').click();
  const [repeat, conflict] = get('correction-actions').children;
  repeat.click();
  assert.match(get('feedback').textContent, /第 2 段.*重复 7 行/);
  conflict.click();
  assert.match(get('feedback').textContent, /第 13 段.*冲突 1 行/);
  get('window-parts').children[0].click();
  assert.match(get('range').textContent, /第 1–12 段/);
  get('opening-fixed').click();
  get('opening-choices').children[0].click();
  assert.match(jump.textContent, /2\/4.*第 12 段/);
  jump.click();
  assert.match(get('feedback').textContent, /第 12 段.*计入 3 次/);
  conflict.click();
  assert.match(get('feedback').textContent, /第 25 段.*冲突 1 行/);
  jump.click();
  assert.match(get('feedback').textContent, /第 13 段.*排除 1 行/);
  assert.match(jump.textContent, /4\/4.*第 25 段/);
  get('opening-rows').children[0].children[0].children[0].click();
  assert.match(jump.textContent, /1\/4.*第 3 段/);
  assert.equal(get('panel').focused, true);
});

test('48 小时只需三次到最晚一处，不遍历无关页，首末页之间可往返', () => {
  const current = require('./stats.js');
  let reads = 0;
  const get = load(scatteredPeaks([1, 1440, 2880], 2880 * 60000), {
    ...current,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      const { minutes } = result.sessions[0];
      const other = minutes[1200];
      Object.defineProperty(minutes, 1200, { get() { reads++; return other; } });
      return result;
    }
  });
  assert.ok(reads > 0);
  reads = 0;
  for (const n of [1, 1440, 2880, 1]) {
    get('jump').click();
    const rows = get('minute-rows').children;
    assert.equal(rows.length, 12);
    const target = rows[(n - 1) % 12].children[0];
    assert.ok(target.textContent.startsWith('第 ' + n + ' 段 · '));
    assert.equal(target.focused, true);
    assert.equal(get('chart').children.length, 1);
    assert.equal(get('previous').attrs['aria-disabled'], String(n === 1));
    assert.equal(get('next').attrs['aria-disabled'], String(n === 2880));
  }
  assert.equal(reads, 0);
});

test('整场 2880 处并列完整遍历只画 240 页，最后一处回到开场', () => {
  const startMs = 33987;
  const get = load({
    spans: [{ id: 1, startMs, endMs: startMs + 2880 * 60000 }],
    events: Array.from({ length: 2880 }, (_, i) =>
      ({ sessionId: 1, eventId: i + 1, atMs: startMs + i * 60000, kind: 'gift' }))
  });
  const jump = get('jump');
  let chart;
  let pages = 0;
  for (let n = 1; n <= 2880; n++) {
    assert.equal(jump.textContent, '定位峰值 ' + n + '/2880 · 第 ' + n + ' 段');
    jump.click();
    if (get('chart').children[0] !== chart) {
      chart = get('chart').children[0];
      pages++;
    }
    assert.equal(get('minute-rows').children.length, 12);
    const th = get('minute-rows').children[(n - 1) % 12].children[0];
    assert.equal(th.focused, true);
    assert.ok(th.textContent.includes('分段峰值 ' + n + '/2880'));
  }
  assert.equal(pages, 240);
  assert.match(get('feedback').textContent, /第 2880 处，第 2880 段.*1970-01-03 07:59:33\.987/);
  jump.click();
  assert.equal(get('minute-rows').children[0].children[0].focused, true);
  assert.match(get('feedback').textContent, /第 1 处，第 1 段.*1970-01-01 08:00:33\.987/);
});

test('32 场共 10080 段交叉切换，同段新增一组重放仍保留一次，打破两场并列', () => {
  const spans = [];
  const events = [];
  const targets = [];
  for (let i = 0; i < 32; i++) {
    const id = i + 1;
    const startMs = Date.UTC(2026, 11, 31, 15, 56, 59, 999) + i;
    spans.push({ id, startMs, endMs: startMs + 315 * 60000 - (i % 2 ? 59999 : 0) });
    const add = (index, eventId) => events.push({ sessionId: id, eventId, atMs: startMs + index * 60000, kind: 'chat' });
    const positions = [i % 12, 12 + 7 * i, 314].slice(0, i % 4);
    let n = 1;
    for (const index of positions) {
      for (let j = 0; j < 3; j++) add(index, n++);
    }
    if (positions.length) {
      for (let j = 0; j < 12; j++) add(11, 100);
    }
    add(11, 101);
    add(314, 101);
    // 场次 12 和 24 的首个候选也在第 12 段，3 次加上重放组的 1 次，成为单峰。
    targets.push(id === 12 || id === 24 ? [11] : positions);
  }
  const get = load({ spans: spans.reverse(), events: events.reverse() });
  assert.match(get('balance').textContent, /496 行 = 计入 168 \+ 重复 264 \+ 冲突 64/);
  for (let n = 0; n < 96; n++) {
    const i = (17 * n + 11) % 32;
    get('choices').children[i].click();
    const places = targets[i];
    const jump = get('jump');
    assert.equal(jump.attrs['aria-disabled'], String(!places.length));
    assert.equal(get('peak-return').hidden, !places.length);
    assert.equal(get('peak-hint').hidden, places.length <= 1);
    if (!places.length) {
      jump.click();
      assert.equal(get('peak').textContent, '无峰值');
      continue;
    }
    for (const index of [...places, places[0]]) {
      jump.click();
      const th = get('minute-rows').children[index % 12].children[0];
      assert.equal(th.focused, true);
      assert.ok(th.textContent.startsWith('第 ' + (index + 1) + ' 段 · '));
      const count = i === 11 || i === 23 ? 4 : 3;
      assert.ok(get('feedback').textContent.includes('计入 ' + count + ' 次'));
    }
  }
});

test('单峰不足一分钟仍可聚焦，全冲突和空场禁用定位且不残留标签', () => {
  const spans = [1, 2, 3].map(id => ({ id, startMs: 0, endMs: 1 }));
  const row = { sessionId: 1, eventId: 1, atMs: 0, kind: 'chat' };
  const events = [row, row, { ...row, sessionId: 2 }, { ...row, sessionId: 2, kind: 'gift' }];
  const get = load({ spans, events });
  const jump = get('jump');
  const [a, b, c] = get('choices').children;
  for (const button of [a, b, c, a]) {
    button.click();
    const hasPeak = button === a;
    assert.equal(get('peak-return').hidden, !hasPeak);
    assert.equal(get('peak-hint').hidden, true);
    assert.equal(get('peak-hint').textContent, '');
    assert.equal(jump.attrs['aria-disabled'], String(!hasPeak));
    assert.equal(jump.textContent, hasPeak ? '定位峰值 · 第 1 段' : '定位分段峰值');
    const old = get('feedback').textContent;
    const chart = get('chart').children[0];
    get('minute-details').open = false;
    jump.click();
    assert.equal(get('minute-details').open, hasPeak);
    assert.equal(get('chart').children[0], chart);
    if (hasPeak) {
      assert.equal(get('minute-rows').children[0].children[0].focused, true);
      assert.match(get('feedback').textContent, /第 1 段仅 0\.001 秒.*校正前 2 行，计入 1 次，排除 1 行/);
      assert.doesNotMatch(get('feedback').textContent, /并列/);
    } else {
      assert.equal(get('feedback').textContent, old);
      assert.equal(get('peak').textContent, '无峰值');
    }
  }
});

test('固定峰值缺失、并列遗漏、首段错位或峰高矛盾时暂停定位，保留连续窗、分钟表及切场恢复', () => {
  const current = require('./stats.js');
  for (const edit of [
    s => { delete s.peak; }, s => { s.peak = null; }, s => { s.peak.ties--; },
    s => { s.peak.count = 31; }, s => { s.peak.index++; }, s => { s.stats.raw++; }
  ]) {
    const get = load(undefined, {
      ...current,
      summarize(spans, events) {
        const result = current.summarize(spans, events);
        edit(result.sessions[0]);
        return result;
      }
    });
    assert.equal(get('review').hidden, false);
    assert.equal(get('peak').textContent, '待核对');
    assert.equal(get('peak-at').textContent, '—');
    assert.match(get('finding').textContent, /校正后分段峰值待核对/);
    assert.equal(get('jump').attrs['aria-disabled'], 'true');
    assert.equal(get('peak-return').hidden, true);
    assert.match(get('peak-hint').textContent, /暂停峰值定位/);
    get('minute-details').open = false;
    get('jump').click();
    assert.equal(get('minute-details').open, false);
    assert.equal(get('window-count').textContent, '30 次');
    assert.match(get('window-diff').textContent, /待核对/);
    assert.ok(get('minute-rows').children.every(row => row.className !== 'maximum'));
    get('window-parts').children[0].click();
    assert.equal(get('minute-details').open, true);
    get('choices').children[1].click();
    assert.match(get('jump').textContent, /1\/2.*第 14 段/);
    assert.equal(get('peak-return').hidden, false);
    assert.equal(get('peak').textContent, '15 次');
    assert.equal(get('window-diff').textContent, '比固定分段峰值多 2 次');
  }
});

test('缺索引组件回退最早峰翻页，保留两处高亮和连续窗定位，空场清理提示', () => {
  const get = load(undefined, undefined, 'peak-index.js');
  get('choices').children[1].click();
  const jump = get('jump');
  assert.equal(get('review').hidden, false);
  assert.equal(jump.textContent, '最早峰所在页');
  assert.equal(get('peak-return').hidden, true);
  assert.equal(get('peak-hint').hidden, false);
  assert.match(get('peak-hint').textContent, /仅可跳至最早峰所在页/);
  assert.equal(jump.attrs['aria-disabled'], 'false');
  jump.click();
  assert.match(get('range').textContent, /第 13–24 段/);
  assert.equal(get('minute-rows').children.filter(row => row.className === 'maximum').length, 2);
  assert.equal(jump.attrs['aria-disabled'], 'true');
  const chart = get('chart').children[0];
  jump.click();
  assert.equal(get('chart').children[0], chart);
  get('window-parts').children[0].click();
  assert.match(get('range').textContent, /第 1–12 段/);
  assert.equal(jump.attrs['aria-disabled'], 'false');
  get('choices').children[2].click();
  assert.equal(jump.attrs['aria-disabled'], 'true');
  assert.equal(get('peak-hint').textContent, '');
  assert.equal(get('peak-hint').hidden, true);
});

test('分段定位的说明、返回链接、键盘行焦点和状态文本只含可公开的合成汇总', () => {
  assert.match(html, /<button id="jump" type="button" aria-controls="minute-details" aria-describedby="peak-hint"/);
  assert.match(html, /<details id="minute-details"[\s\S]*<a id="peak-return" href="#jump" hidden>返回分段峰值定位<\/a>[\s\S]*<\/details>/);
  assert.match(html, /手动翻页不改变顺序/);
  assert.match(css, /#jump \{[^}]*scroll-margin-block[^}]*overflow-wrap: anywhere/);
  assert.match(css, /tbody th\[tabindex\]:focus \{ outline: 3px solid/);
  assert.match(css, /forced-colors: active[\s\S]*tbody th\[tabindex\]:focus \{ outline-color: Highlight/);
  const current = require('./stats.js');
  const get = load(scatteredPeaks([3, 12, 13, 25], 1440001), {
    ...current,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      result.sessions[0].minutes.forEach(b => { b.note = '合成附注'; });
      return result;
    }
  });
  assert.equal(get('peak-return').hidden, false);
  assert.match(get('peak-hint').textContent, /按时间循环.*校正后/);
  for (let i = 0; i < 4; i++) {
    get('jump').click();
    const fields = ['jump', 'peak-hint', 'peak-return', 'feedback', 'minute-rows'].map(get);
    assert.doesNotMatch(JSON.stringify(fields), /956718|eventId|atMs|合成附注|NaN|Infinity|undefined/);
  }
});

test('反复切换不叠加节点，柱高有限，零值为零，跨段纵轴一致', () => {
  const get = load();
  const bars = () => get('chart').children[0].children.filter(n => n.tag === 'rect');
  for (let i = 0; i < 90; i++) {
    get('choices').children[i % 3].click();
    if (i % 3 === 1) {
      const before = Number(bars()[0].attrs.height) / 2;
      get('next').click();
      assert.equal(Number(bars()[0].attrs.height) / 9, before);
    }
    assert.equal(get('chart').children.length, 1);
    assert.equal(get('audit').children.length, 7);
    assert.equal(bars().length, get('minute-rows').children.length * 2);
    for (const { attrs } of bars()) {
      assert.ok(Number.isFinite(Number(attrs.y)) && Number(attrs.height) >= 0 && Number(attrs.height) <= 144);
      if (i % 3 === 2) assert.equal(attrs.height, '0');
    }
  }
});

test('缺少样本、非法区间及无分母时隐藏结果，只显示静态说明', () => {
  for (const sample of [null, { spans: [{ id: 1, startMs: 0, endMs: 0 }], events: [] }, { spans: [], events: [] }]) {
    const get = load(sample);
    assert.equal(get('review').hidden, true);
    assert.match(get('notice').textContent, /无法/);
  }
});

function rateSample(lengths) {
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  const spans = lengths.map((ms, i) => ({ id: i + 1, startMs, endMs: startMs + ms }));
  const events = spans.map(({ id }) => ({ sessionId: id, eventId: 1, atMs: startMs, kind: 'chat' }));
  return { spans, events };
}

test('1 毫秒到满一分钟，按原始时长区分折算均值与完整窗口，保留精度和峰值', () => {
  for (const [ms, rate] of [[1, '60000.00'], [30000, '2.00'], [59999, '1.00'], [60000, '1.00'], [60001, '1.00']]) {
    const get = load(rateSample([ms]));
    const short = ms < 60000;
    assert.equal(get('rate').textContent, rate + ' 次');
    assert.equal(get('count').textContent, '1 次');
    assert.equal(get('peak').textContent, '1 次');
    assert.equal(get('window-count').textContent, short ? '无完整窗口' : '1 次');
    assert.equal(get('rate-note').hidden, !short);
    assert.equal(get('overview-short').hidden, !short);
    assert.equal(get('rate-note').textContent, short
      ? '本场观察 ' + ms / 1000 + ' 秒，计入 1 次。每分钟均值按实长折算。' : '');
    assert.equal(get('feedback').textContent.includes('按实长折算'), short);
    if (short) {
      assert.equal(get('feedback').textContent.split('按实长折算').length, 2);
      assert.match(get('overview-short').textContent, /不足 60 秒.*折算/);
    }
  }
});

test('相同合计对应不同的完整分钟资格，按场核对短场时长和实际贡献', () => {
  const titles = [];
  for (const [lengths, expected] of [
    [[40000, 40000, 40000], /3 场均不足 60 秒，共观察 120 秒，计入 3 次.*不跨场拼接/],
    [[30000, 30000, 60000], /其中 2 场不足 60 秒，共观察 60 秒，计入 2 次/],
    [[1, 59998, 60001], /其中 2 场不足 60 秒，共观察 59\.999 秒，计入 2 次/]
  ]) {
    const get = load(rateSample(lengths));
    const note = get('overview-short').textContent;
    titles.push(get('overview-title').textContent);
    assert.match(note, expected);
    get('opening-choices').children[0].click();
    assert.ok(get('opening-summary').textContent.includes('纳入 ' + (lengths[2] >= 60000 ? 1 : 0) + ' / 3 场'));
    for (const [i, ms] of lengths.entries()) {
      rowButton(get, 'opening', i).click();
      assert.equal(get('rate-note').hidden, ms >= 60000);
      assert.equal(get('overview-short').textContent, note);
    }
  }
  assert.equal(new Set(titles).size, 1);
  assert.match(titles[0], /3 次互动.*2 分 0 秒.*1\.50 次/);
});

test('重放、全冲突、空场和长场短尾共享开场毫秒，三处选场均清除上一场的折算提示', () => {
  const sample = rateSample([1, 29999, 30000, 720001]);
  const [a, b, , d] = sample.events;
  const last = { ...d, atMs: d.atMs + 720000 };
  sample.events = [last, a, b, a, b, { ...b, kind: 'sc' }, { ...a, atMs: a.atMs + 1 }, last];
  const stats = require('./stats.js');
  const get = load(sample, {
    ...stats,
    summarize(...args) {
      const result = stats.summarize(...args);
      // 首场重建原峰会生成视图副本，折算说明仍按原场次关联。
      delete result.sessions[0].rawPeak;
      return result;
    }
  });
  assert.match(get('overview-title').textContent, /2 次互动.*13 分 0\.001 秒.*0\.15 次/);
  assert.match(get('balance').textContent, /计入 2 .*重复 2 .*冲突 3 .*场外 1/);
  const summary = get('overview-short').textContent;
  assert.match(summary, /其中 3 场不足 60 秒，共观察 60 秒，计入 1 次/);
  get('opening-fixed').click();
  get('halves-details').open = true;
  for (let i = 0; i < 4; i++) {
    get('choices').children[0].click();
    assert.match(get('rate-note').textContent, /0\.001 秒，计入 1 次/);
    assert.match(get('finding').textContent, /重算/);
    assert.equal((get('feedback').textContent.match(/0\.001 秒/g) || []).length, 1);
    assert.equal(get('rate').textContent, '60000.00 次');
    rowButton(get, 'opening', 1).click();
    assert.match(get('rate-note').textContent, /29\.999 秒，计入 0 次/);
    assert.match(get('correction-actions').textContent, /冲突 3 行/);
    get('choices').children[2].click();
    assert.match(get('rate-note').textContent, /30 秒，计入 0 次/);
    rowButton(get, 'halves', 0).click();
    assert.equal(get('rate-note').hidden, true);
    assert.equal(get('rate-note').textContent, '');
    assert.match(get('peak-tail').textContent, /第 13 段仅 0\.001 秒/);
    assert.equal(get('window-count').textContent, '1 次');
    assert.doesNotMatch(get('feedback').textContent, /按实长折算/);
    get('jump').click();
    assert.match(get('range').textContent, /第 13–13 段/);
    assert.equal(get('overview-short').textContent, summary);
  }
});

test('缺少可选组件时保留折算口径和窗口资格，原有完整场不加提示', () => {
  for (const skip of ['short-rate.js', 'sparse-rate.js', 'peak-tail.js', 'trend-axis.js', 'window-absence.js']) {
    const get = load(rateSample([59999, 60000]), undefined, skip);
    assert.equal(get('review').hidden, false);
    assert.equal(get('rate').textContent, '1.00 次');
    assert.match(get('rate-note').textContent, /按实长折算/);
    const summary = get('overview-short').textContent;
    if (skip === 'short-rate.js') {
      assert.match(summary, /短场小计待核对/);
      assert.doesNotMatch(summary, /共观察|计入/);
    } else assert.match(summary, /其中 1 场不足 60 秒，共观察 59\.999 秒，计入 1 次/);
    assert.equal(get('window-count').textContent, '无完整窗口');
    get('choices').children[1].click();
    assert.equal(get('rate').textContent, '1.00 次');
    assert.equal(get('rate-note').hidden, true);
    assert.equal(get('window-count').textContent, '1 次');
  }
  const get = load();
  assert.equal(get('overview-short').hidden, true);
  for (const b of get('choices').children) {
    b.click();
    assert.equal(get('rate-note').hidden, true);
    assert.doesNotMatch(get('feedback').textContent, /折算/);
  }
});

test('分母、次数或排除行不一致时暂停短场小计，其他单场不受影响', () => {
  const stats = require('./stats.js');
  for (const field of ['durationMs', 'kinds', 'duplicates', 'total']) {
    const get = load(rateSample([1, 59999, 60001]), {
      ...stats,
      summarize(...args) {
        const result = stats.summarize(...args);
        const first = result.sessions[0].stats;
        if (field === 'total') result.totals.durationMs++;
        else if (field === 'kinds') first.kinds.chat++;
        else first[field]++;
        return result;
      }
    });
    const summary = get('overview-short');
    if (field === 'total') {
      assert.equal(summary.hidden, true);
      assert.match(get('overview-title').textContent, /待核对/);
      assert.match(get('rate-note').textContent, /0\.001 秒/);
    } else {
      assert.match(summary.textContent, /小计待核对/);
      assert.doesNotMatch(summary.textContent, /共观察|计入/);
      if (field !== 'duplicates') {
        assert.equal(get('rate').textContent, '待核对');
        assert.equal(get('rate-note').hidden, true);
        assert.doesNotMatch(get('feedback').textContent, /按实长折算/);
      }
    }
    get('choices').children[1].click();
    assert.match(get('rate-note').textContent, /59\.999 秒，计入 1 次/);
  }
});

test('单场和合计均值关联文字说明，强制颜色下保留边界，选场只播报一次折算口径', () => {
  assert.match(html, /id="overview-title" aria-describedby="overview-short"/);
  assert.match(html, /id="rate" aria-describedby="rate-note"/);
  assert.match(html, /短场小计包含空场和校正后为零的场次，已计入合计/);
  assert.match(css, /#overview-short, #rate-note[^}]*overflow-wrap: anywhere/);
  assert.match(css, /forced-colors: active[\s\S]*#overview-short, #rate-note \{ border-color: CanvasText/);
  const get = load(rateSample([1, 60000]));
  for (const id of ['rate-note', 'overview-short']) {
    assert.equal(get(id).hidden, false);
    assert.ok(get(id).textContent);
  }
  assert.match(get('feedback').textContent, /平均每分钟60000\.00 次，按实长折算。连续 60 秒无完整窗口/);
  assert.equal(get('feedback').textContent.split('折算').length, 2);
});

test('短场与长场合计达场数、分钟和行数上限，切图换档不重算或披露明细', () => {
  const stats = require('./stats.js');
  const sample = rateSample(Array.from({ length: 32 }, (_, i) =>
    i < 16 ? (i % 2 ? 59999 : 1) : 629 * 60000));
  const start = sample.spans[0].startMs;
  sample.events = Array.from({ length: 50000 }, (_, i) => ({
    sessionId: i % 32 + 1, eventId: 873421, atMs: start, kind: i < 8 ? 'gift' : 'chat'
  }));
  const blocked = { get() { assert.fail('不得读取附注或事件'); } };
  Object.defineProperty(sample.events[0], 'note', blocked);
  assert.throws(() => stats.summarize(sample.spans, sample.events.concat(sample.events[0])), RangeError);
  let calls = 0;
  let reads = 0;
  const get = load(sample, {
    ...stats,
    summarize(...args) {
      calls++;
      const r = stats.summarize(...args);
      for (const s of r.sessions) {
        Object.defineProperty(s, 'events', blocked);
        Object.defineProperty(s, 'note', blocked);
      }
      const distant = r.sessions[31].minutes;
      const original = distant[500];
      Object.defineProperty(distant, 500, { get() { reads++; return original; } });
      return r;
    }
  });
  assert.match(get('balance').textContent, /50000 行 = 计入 24 \+ 重复 37472 \+ 冲突 12504/);
  assert.match(get('overview-title').textContent, /10072 分 0 秒.*0\.00238 次/);
  const note = get('overview-short').textContent;
  assert.match(note, /其中 16 场不足 60 秒，共观察 480 秒，计入 8 次/);
  for (let i = 0; i < 32; i++) {
    get('choices').children[i].click();
    const before = reads;
    const info = get('rate-note').textContent;
    if (i < 16) assert.ok(info.includes((i % 2 ? '59.999' : '0.001') + ' 秒，计入 ' + (i < 8 ? 0 : 1) + ' 次'));
    else assert.equal(info, '');
    assert.doesNotMatch(info + note + get('feedback').textContent, /873421|eventId|atMs|附注/);
    get('opening-choices').children[i % 3].click();
    get('net-only').click();
    assert.equal(get('overview-short').textContent, note);
    assert.equal(get('rate-note').textContent, info);
    assert.equal(reads, before);
  }
  assert.equal(calls, 1);
});

test('稀疏互动均值按毫秒判断，重放不能让小正值变成零或跨过半分位', () => {
  const event = { sessionId: 1, eventId: 1, atMs: 0, kind: 'chat' };
  for (const [endMs, text] of [[11999999, '0.01'], [12000000, '0.01'], [12000001, '略低于 0.005'],
    [12060000, '0.00498'], [172800000, '0.00035']]) {
    const get = load({ spans: [{ id: 1, startMs: 0, endMs }], events: [event, event] });
    assert.equal(get('rate').textContent, text + ' 次');
    assert.ok(get('overview-title').textContent.endsWith('平均每分钟 ' + text + ' 次'));
    assert.match(get('balance').textContent, /计入 1 .*重复 1/);
    assert.equal(get('peak').textContent, '1 次');
    assert.equal(get('window-count').textContent, '1 次');
  }
});

test('重叠场次分母相加并保留一毫秒尾段，合计不平均各场舍入值', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  const event = { sessionId: 1, eventId: 1, atMs: startMs, kind: 'sc' };
  for (const delta of [-1, 0, 1]) {
    const spans = [60000, 11940000 + delta].map((ms, i) => ({ id: i + 1, startMs, endMs: startMs + ms }));
    const get = load({ spans, events: [event, event, { ...event, atMs: startMs + 60000 }] });
    const overview = get('overview-title').textContent;
    assert.ok(overview.endsWith(delta === 1 ? '略低于 0.005 次' : '0.01 次'));
    assert.match(get('balance').textContent, /计入 1 .*重复 1 .*冲突 0 .*场外 1/);
    assert.match(get('period').textContent, /2026-12-31 23:59:59\.999.*2027-01-01/);
    assert.equal(get('rate').textContent, '1.00 次');
    get('choices').children[1].click();
    assert.equal(get('rate').textContent, '0.00 次');
    assert.equal(get('overview-title').textContent, overview);
  }
});

test('20、21、32 场分别核对按档与固定十分钟，小值不改变单场和前后五分钟', () => {
  for (const [size, text] of [[20, '0.01'], [21, '0.00476'], [32, '0.00313']]) {
    const spans = Array.from({ length: size }, (_, i) => ({ id: i + 1, startMs: 0, endMs: 600000 }));
    const row = { sessionId: 1, eventId: 1, atMs: 0, kind: 'chat' };
    const get = load({ spans, events: [row, row] });
    const [, five, ten] = get('opening-choices').children;
    const summary = () => get('opening-summary').textContent;
    const ratio = '1 次 / ' + size * 10 + ' 分钟';
    const expected = '每分钟 ' + text + ' 次';
    assert.ok(get('overview-title').textContent.endsWith(expected));
    ten.click();
    for (let i = 0; i < 3; i++) {
      assert.ok(summary().includes(ratio + ' · 平均' + expected));
      assert.match(summary(), /重复 1 行.*冲突 0 行/);
      assert.equal(get('opening-rows').children[0].children[3].textContent, '0.10 次');
      assert.equal(get('opening-rows').children[1].children[3].textContent, '0.00 次');
      if (i < 2) get('opening-fixed').click();
      if (i === 0) {
        assert.equal(ten.textContent, '10 分钟 ' + expected + ' ' + ratio);
        const [first, second] = get('halves-values').children;
        assert.match(first.textContent, /每分钟 0\.01 次.*计入 1 次/);
        assert.match(second.textContent, /每分钟 0\.00 次.*计入 0 次/);
        five.click();
        assert.match(summary(), /每分钟 0\.01 次/);
        ten.click();
      }
    }
    assert.equal(ten.textContent, '10 分钟');
    assert.equal(get('rate').textContent, '0.10 次');
  }
});

test('切换稀疏长场、全冲突、空场与普通场，状态区、峰值和长文本样式不残留', () => {
  const spans = [201, 201, 201, 1].map((n, i) => ({ id: i + 1, startMs: 0, endMs: n * 60000 }));
  const event = { sessionId: 1, eventId: 947183, atMs: 201 * 60000 - 1, kind: 'gift' };
  const conflict = { ...event, sessionId: 2 };
  const events = [event, event, conflict, { ...conflict, kind: 'chat' }, { ...event, sessionId: 4, atMs: 0 }];
  const get = load({ spans, events });
  const values = ['0.00498 次', '0.00 次', '0.00 次', '1.00 次'];
  for (let i = 0; i < 24; i++) {
    const index = i % values.length;
    get('choices').children[index].click();
    assert.equal(get('rate').textContent, values[index]);
    assert.equal(get('rate').className, index === 0 ? 'long-rate' : '');
    assert.ok(get('feedback').textContent.includes('平均每分钟' + values[index]));
    assert.equal(get('peak').textContent, index === 0 || index === 3 ? '1 次' : '无峰值');
    assert.equal(get('window-count').textContent, get('peak').textContent);
    if (index === 1) assert.match(get('audit').textContent, /冲突排除2 行/);
    if (index === 0) {
      get('jump').click();
      assert.match(get('range').textContent, /第 193–201 段/);
      const last = get('minute-rows').children[8].children;
      assert.deepEqual(last.slice(1).map(cell => cell.textContent), ['2', '1', '1']);
      assert.equal(last[0].focused, true);
      assert.equal(get('rate').textContent, values[0]);
    }
  }
});

test('缺少小值组件仍提示正均值上界，普通值、真零和无分母分开处理', () => {
  const spans = Array.from({ length: 21 }, (_, i) => ({ id: i + 1, startMs: 0, endMs: i ? 600000 : 12060000 }));
  const events = [{ sessionId: 1, eventId: 1, atMs: 0, kind: 'chat' }];
  const get = load({ spans, events }, undefined, 'sparse-rate.js');
  assert.equal(get('rate').textContent, '不足 0.005 次');
  assert.match(get('overview-title').textContent, /不足 0\.005 次/);
  get('opening-fixed').click();
  const ten = get('opening-choices').children[2];
  ten.click();
  assert.match(ten.textContent, /不足 0\.005 次.*1 次 \/ 210 分钟/);
  assert.match(get('opening-summary').textContent, /不足 0\.005 次/);
  assert.equal(get('opening-rows').children[0].children[3].textContent, '0.10 次');
  get('choices').children[1].click();
  assert.equal(get('rate').textContent, '0.00 次');
  assert.doesNotMatch(get('feedback').textContent, /不足 0\.005/);
  const empty = load({ spans: [], events: [] }, undefined, 'sparse-rate.js');
  assert.match(empty('notice').textContent, /无法计算平均值/);
  assert.equal(empty('review').hidden, true);
});

test('字段混用导致分母或计入次数相互矛盾时暂停相关均值，保留可核对的窗口和其他场次', () => {
  const current = require('./stats.js');
  const spans = [1, 2].map(id => ({ id, startMs: 0, endMs: 12000000 }));
  const events = [{ sessionId: 1, eventId: 1, atMs: 0, kind: 'chat' }];
  for (const [scope, edit] of [
    ['total', t => { t.durationMs = 0; }], ['total', t => { t.durationMs++; }],
    ['total', t => { t.count = 0; }], ['session', t => { t.durationMs = 0; }],
    ['session', t => { delete t.durationMs; }], ['session', t => { t.durationMs++; }],
    ['session', t => { t.count = 0; }]
  ]) {
    const get = load({ spans, events }, {
      ...current,
      summarize(spans, events) {
        const result = current.summarize(spans, events);
        edit(scope === 'total' ? result.totals : result.sessions[0].stats);
        return result;
      }
    });
    assert.equal(get('review').hidden, false);
    if (scope === 'total') {
      assert.match(get('overview-title').textContent, /待核对.*无法计算平均值/);
      assert.equal(get('rate').textContent, '0.01 次');
    } else {
      assert.equal(get('rate').textContent, '待核对');
      assert.match(get('feedback').textContent, /平均每分钟待核对/);
    }
    for (const id of ['rate', 'period', 'overview-title', 'feedback', 'choices']) {
      assert.doesNotMatch(get(id).textContent, /NaN|Infinity|undefined/);
    }
    assert.equal(get('window-count').textContent, '1 次');
    get('choices').children[1].click();
    assert.equal(get('rate').textContent, '0.00 次');
    assert.equal(get('window-count').textContent, '无峰值');
  }
});

test('稀疏显示只读取必要的汇总值，状态有文字、可换行，切档不重算统计', () => {
  const current = require('./stats.js');
  const spans = Array.from({ length: 32 }, (_, i) => ({ id: i + 1, startMs: 0, endMs: 315 * 60000 }));
  const event = { sessionId: 1, eventId: 947183, atMs: 0, kind: 'gift' };
  const extra = { ...event };
  Object.defineProperty(extra, 'note', { enumerable: true, get() { assert.fail('不读附注'); } });
  let calls = 0;
  const get = load({ spans, events: [event, event, extra] }, {
    ...current,
    summarize(spans, events) {
      calls++;
      const result = current.summarize(spans, events);
      for (const t of [result.totals, ...result.sessions.map(s => s.stats)]) {
        Object.defineProperty(t, 'perMinute', { get() { assert.fail('不读取浮点均值'); } });
      }
      return result;
    }
  });
  assert.match(get('overview-title').textContent, /观察 10080 分 0 秒.*0\.00010 次/);
  assert.equal(get('rate').textContent, '0.00317 次');
  assert.match(html, /id="feedback" role="status" aria-atomic="true"/);
  assert.match(html, /id="opening-summary" role="status" aria-atomic="true"/);
  assert.match(css, /#rate\.long-rate[^}]*overflow-wrap: anywhere/);
  get('opening-fixed').click();
  get('opening-choices').children[2].click();
  assert.match(get('opening-summary').textContent, /1 次 \/ 320 分钟.*0\.00313 次/);
  const fields = ['rate', 'overview-title', 'opening-summary', 'opening-choices', 'feedback'].map(get);
  assert.doesNotMatch(JSON.stringify(fields), /947183|eventId|atMs|附注|undefined|NaN|Infinity/);
  assert.equal(calls, 1);
});

test('分母保留毫秒，恰好半分位的 1.005 次每分钟进位到 1.01', () => {
  for (const [delta, value] of [[-1, '1.01'], [0, '1.01'], [1, '1.00']]) {
    const get = load({
      spans: [{ id: 1, startMs: 0, endMs: 12000000 + delta }],
      events: Array.from({ length: 201 }, (_, i) => ({ sessionId: 1, eventId: i + 1, atMs: i, kind: 'chat' }))
    });
    assert.equal(get('rate').textContent, value + ' 次');
    assert.ok(get('overview-title').textContent.endsWith(value + ' 次'));
  }
});

test('跨日同一钟点的校正前后峰值可分辨，末页只有一个区间', () => {
  const day = 86400000;
  const e = { sessionId: 1, eventId: 1, atMs: 0, kind: 'chat' };
  const get = load({
    spans: [{ id: 1, startMs: 0, endMs: day + 10000 }],
    events: [e, e, e, { ...e, eventId: 2, atMs: day }, { ...e, eventId: 3, atMs: day }]
  });
  assert.match(get('finding').textContent, /01-01 08:00（3 行）.*01-02 08:00（2 次）/);
  get('jump').click();
  assert.equal(get('minute-rows').children.length, 1);
  assert.match(get('range').textContent, /01-02/);
  assert.equal(get('next').attrs['aria-disabled'], 'true');
});

function chartLabels(get, name = 'tick') {
  return get('chart').children[0].children.filter(el => el.tag === 'text' && el.attrs.class === name);
}

// 固定三段的计入次数，只改变首段重放量。最晚一处并列峰仅观察 1 毫秒。
function replayTrend(n = 4096) {
  const startMs = Date.UTC(2026, 11, 31, 15, 55, 33, 987);
  const spans = [{ id: 1, startMs, endMs: startMs + 720001 }];
  const row = (eventId, index, kind = 'chat') => ({ sessionId: 1, eventId, kind, atMs: startMs + index * 60000 });
  const events = Array.from({ length: n }, () => row(1, 0));
  events.push(row(2, 1), row(3, 1, 'gift'), row(4, 12, 'sc'), row(5, 12, 'gift'));
  return { spans, events };
}

function trendBars(get, cls = 'net-bar') {
  return get('chart').children[0].children.filter(el => el.attrs.class === cls);
}

const barHeights = get => trendBars(get).map(el => +el.attrs.height);

test('同一计入趋势在四档重放下单独定标，恢复双柱时逐项还原', () => {
  for (const n of [4, 144, 4096, 49996]) {
    const get = load(replayTrend(n));
    const original = JSON.stringify(get('chart').children);
    const rows = get('minute-rows').children;
    assert.deepEqual(barHeights(get).slice(0, 3), [144 / n, 288 / n, 0]);
    const toggle = get('net-only');
    assert.equal(toggle.hidden, false);
    assert.equal(toggle.attrs['aria-pressed'], 'false');
    assert.equal(get('legend-raw').hidden, false);
    toggle.click();
    assert.equal(toggle.attrs['aria-pressed'], 'true');
    assert.equal(get('legend-raw').hidden, true);
    assert.equal(trendBars(get, 'raw-bar').length, 0);
    assert.deepEqual(barHeights(get), [72, 144, ...Array(10).fill(0)]);
    assert.deepEqual(chartLabels(get, '').map(t => t.textContent), ['0', '1', '2']);
    assert.match(get('chart-scale').textContent, /只看校正后.*0–2 次.*每格 1 次/);
    assert.ok(get('feedback').textContent.includes(get('chart-scale').textContent));
    assert.equal(get('minute-rows').children, rows);
    assert.equal(get('count').textContent, '5 次');
    assert.match(get('finding').textContent, /第 1 段计入 1 次/);
    toggle.click();
    assert.equal(toggle.attrs['aria-pressed'], 'false');
    assert.equal(get('legend-raw').hidden, false);
    assert.equal(JSON.stringify(get('chart').children), original);
    assert.ok(get('chart-scale').textContent.includes('0–' + n + '，'));
    assert.equal(get('minute-rows').children, rows);
  }
});

test('末页才有全场最高柱，首页不自行放大，切换保留滚动位置、折叠状态和跨年精确刻度', () => {
  const sample = replayTrend();
  const last = sample.events.at(-1);
  for (let id = 6; id <= 10; id++) sample.events.push({ ...last, eventId: id });
  const get = load(sample);
  const toggle = get('net-only');
  const clock = () => chartLabels(get).map(t => t.textContent);
  const firstPage = clock();
  const period = get('trend-period').textContent;
  get('chart').scrollLeft = 180;
  get('minute-details').open = false;
  toggle.focus();
  toggle.click();
  assert.equal(get('net-only'), toggle);
  assert.equal(toggle.focused, true);
  assert.equal(get('chart').scrollLeft, 180);
  assert.equal(get('minute-details').open, false);
  assert.equal(get('trend-period').textContent, period);
  assert.deepEqual(clock(), firstPage);
  assert.deepEqual(chartLabels(get, 'tick-date').map(t => t.textContent), ['12-31', '01-01']);
  assert.deepEqual(barHeights(get).slice(0, 3), [18, 36, 0]);
  const scale = get('chart-scale').textContent;
  assert.match(scale, /0–8 次，每格 2 次/);
  const labels = chartLabels(get, 'value');
  const ticks = chartLabels(get);
  trendBars(get).forEach(({ attrs }, i) => {
    assert.equal(+attrs.x + attrs.width / 2, +ticks[i].attrs.x);
    assert.equal(labels[i].attrs.x, ticks[i].attrs.x);
    assert.equal(+labels[i].attrs.y, attrs.y - 8);
    assert.equal(labels[i].textContent, get('minute-rows').children[i].children[2].textContent);
  });
  get('next').click();
  assert.equal(get('chart').scrollLeft, 0);
  assert.deepEqual(clock(), ['00:07:33.987']);
  assert.deepEqual(barHeights(get), [126]);
  assert.equal(get('chart-scale').textContent, scale);
  assert.match(get('feedback').textContent, /UTC\+08:00.*0\.001 秒.*0–8 次/);
  toggle.click();
  assert.deepEqual(barHeights(get), [7 * 144 / 4096]);
  assert.match(get('feedback').textContent, /第 13–13 段.*双柱.*0–4096/);
  get('previous').click();
  assert.deepEqual(clock(), firstPage);
});

test('跨页并列峰、重复与冲突各自继续定位，连续窗跳转保持单柱与分钟明细', () => {
  const sample = replayTrend();
  const a = sample.events[0];
  const b = sample.events.at(-1);
  sample.events.push(b, { ...a, eventId: 6 }, { ...b, eventId: 6 });
  const get = load(sample);
  const [repeat, conflict] = get('correction-actions').children;
  const toggle = get('net-only');
  const jump = get('jump');
  jump.click();
  repeat.click();
  conflict.click();
  toggle.click();
  for (const button of [jump, repeat, conflict]) assert.match(button.textContent, /第 13 段/);
  jump.click();
  assert.match(get('feedback').textContent, /第 2 处.*0\.001 秒.*4 行，计入 2 次，排除 2 行/);
  assert.deepEqual(barHeights(get), [144]);
  assert.equal(get('minute-rows').children[0].children[0].focused, true);
  repeat.click();
  assert.match(get('feedback').textContent, /第 13 段.*重复 1 行，冲突 1 行/);
  get('window-parts').children[0].click();
  assert.deepEqual(barHeights(get).slice(0, 3), [72, 144, 0]);
  assert.equal(trendBars(get, 'raw-bar').length, 0);
  conflict.click();
  assert.match(get('feedback').textContent, /第 13 段.*冲突 1 行/);
  assert.deepEqual(barHeights(get), [144]);
  toggle.click();
  jump.click();
  assert.match(get('feedback').textContent, /第 1 处.*第 2 段/);
  assert.equal(trendBars(get, 'raw-bar').length, 12);
  assert.equal(get('count').textContent, '5 次');
});

test('重叠短场、空场与全冲突反复换场，保留图表模式，清除上场刻度与图例状态', () => {
  const spans = [1, 2, 3].map(id => ({ id, startMs: 0, endMs: 1 }));
  const event = { sessionId: 1, eventId: 1, atMs: 0, kind: 'chat' };
  const events = [event, { ...event, kind: 'gift' }, { ...event, sessionId: 2 }];
  const get = load({ spans, events });
  const toggle = get('net-only');
  toggle.click();
  for (let i = 0; i < 24; i++) {
    const choice = i % 3;
    get('choices').children[choice].click();
    assert.deepEqual(barHeights(get), [choice === 1 ? 144 : 0]);
    assert.equal(get('chart').children.length, 1);
    assert.equal(trendBars(get, 'raw-bar').length, 0);
    assert.equal(get('legend-raw').hidden, true);
    assert.equal(get('chart-scale').textContent.includes('本场计入 0 次'), choice !== 1);
    assert.equal(get('window-count').textContent, '无完整窗口');
    assert.equal(get('jump').attrs['aria-disabled'], String(choice !== 1));
    assert.equal(get('minute-rows').children[0].children[1].textContent, String(2 - choice));
    assert.equal(get('net-only'), toggle);
  }
  toggle.click();
  assert.equal(get('legend-raw').hidden, false);
  assert.equal(trendBars(get, 'raw-bar')[0].attrs.height, '0');
  assert.doesNotMatch(get('chart-scale').textContent, /上限调至/);
});

test('计数不合法时不画负柱、越界柱或非整数柱，保留核对表并可切回正常场次', () => {
  const current = require('./stats.js');
  for (const damage of [
    b => { b.count = -1; }, b => { b.count = b.raw + 1; }, b => { b.count = 1.5; },
    b => { b.count = NaN; }, b => { b.raw = -1; }, b => { b.raw = Infinity; }
  ]) {
    const get = load(undefined, {
      ...current,
      summarize(...args) {
        const result = current.summarize(...args);
        damage(result.sessions[1].minutes[23]);
        return result;
      }
    });
    const toggle = get('net-only');
    toggle.click();
    get('choices').children[1].click();
    assert.equal(get('review').hidden, false);
    assert.equal(toggle.hidden, true);
    assert.equal(toggle.attrs['aria-pressed'], 'false');
    assert.match(get('feedback').textContent, /暂停绘图/);
    assert.equal(get('chart').children.length, 0);
    get('next').click();
    assert.equal(get('chart').children.length, 0);
    assert.equal(get('minute-rows').children.length, 12);
    assert.doesNotMatch(get('range').textContent, /柱顶/);
    assert.deepEqual(get('minute-rows').children[11].children.slice(1).map(el => el.textContent), Array(3).fill('待核对'));
    get('choices').children[0].click();
    assert.equal(toggle.hidden, false);
    assert.equal(trendBars(get, 'raw-bar').length, 12);
  }
});

test('缺纵轴组件回退双柱，缺时间轴或任一峰值组件仍可用已核对次数定标', () => {
  for (const skip of ['trend-scale.js', 'trend-axis.js', 'peak-comparison.js', 'peak-index.js']) {
    const get = load(replayTrend(), undefined, skip);
    const toggle = get('net-only');
    const fallback = skip === 'trend-scale.js';
    assert.equal(toggle.hidden, fallback);
    assert.equal(get('chart-scale').hidden, fallback);
    toggle.click();
    get('next').click();
    assert.equal(get('review').hidden, false);
    assert.equal(get('legend-raw').hidden, !fallback);
    assert.deepEqual(barHeights(get), [fallback ? 288 / 4096 : 144]);
    assert.equal(get('minute-rows').children.length, 1);
    if (skip === 'trend-axis.js') assert.equal(chartLabels(get)[0].textContent, '#13');
  }
  const repaired = editedPeakSample(s => { s.rawPeak.count = 1; });
  assert.match(repaired('chart-scale').textContent, /双柱.*0–8/);
  repaired('net-only').click();
  assert.deepEqual(barHeights(repaired), [24, 144, 144, 48]);
  const uncertain = editedPeakSample(s => { s.peak.count = 1; });
  assert.equal(uncertain('net-only').hidden, true);
  assert.match(uncertain('chart-scale').textContent, /计数待核对/);
  assert.deepEqual(barHeights(uncertain), [18, 108, 108, 36]);
});

test('从开场对比和固定场次返回全场，重新定标，保留选定模式与返回入口', () => {
  const get = load();
  get('net-only').click();
  get('opening-rows').children[1].children[0].children[0].click();
  assert.match(get('chart-scale').textContent, /只看校正后.*0–16 次/);
  assert.equal(get('opening-return').textContent, '返回开场对比');
  get('opening-fixed').click();
  get('halves-details').open = true;
  get('halves-rows').children[0].children[0].children[0].click();
  assert.match(get('chart-scale').textContent, /只看校正后.*0–20 次/);
  assert.equal(get('opening-return').textContent, '返回前后五分钟变化');
  assert.equal(get('window-count').textContent, '30 次');
  assert.equal(get('peak').textContent, '18 次');
  assert.equal(get('net-only').attrs['aria-pressed'], 'true');
});

test('长场只重绘本页，切换不重新读全场、样本或无关字段，图例与状态输出限于汇总', () => {
  const current = require('./stats.js');
  const sample = scatteredPeaks([1, 1440, 2880], 2880 * 60000);
  let summaries = 0;
  let reads = 0;
  const get = load(sample, {
    ...current,
    summarize(...args) {
      summaries++;
      const result = current.summarize(...args);
      const { minutes } = result.sessions[0];
      const other = minutes[1200];
      Object.defineProperty(minutes, 1200, { get() { reads++; return other; } });
      for (const b of minutes) Object.defineProperty(b, 'note', { get() { assert.fail('不读取附注'); } });
      return result;
    }
  });
  assert.ok(reads > 0);
  reads = 0;
  for (let page = 0; page < 3; page++) {
    get('jump').click();
    const rows = get('minute-rows').children;
    for (let i = 0; i < 20; i++) {
      get('net-only').click();
      assert.equal(get('chart').children.length, 1);
      assert.equal(get('minute-rows').children, rows);
      assert.equal(trendBars(get).length, 12);
      assert.equal(trendBars(get, 'raw-bar').length, i % 2 ? 12 : 0);
      const output = ['chart', 'chart-scale', 'net-only', 'legend-raw', 'feedback'].map(get);
      assert.doesNotMatch(JSON.stringify(output), /956718|eventId|atMs|合成附注|NaN|Infinity|undefined/);
    }
  }
  assert.equal(reads, 0);
  assert.equal(summaries, 1);
});

test('32 场共 10080 段逐页对照，按原行直接核对双柱、单柱与柱顶数字', () => {
  const spans = [];
  const events = [];
  const expected = [];
  let seed = 1107;
  function pick(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  }
  for (let id = 1; id <= 32; id++) {
    const startMs = Date.UTC(2026, 11, 31, 15, 55, 33, 987) + id * 123456;
    const duration = 315 * 60000 - (id % 2 ? 59999 : 0);
    spans.push({ id, startMs, endMs: startMs + duration });
    const rows = [];
    const add = (eventId, t, kind = 'chat') => rows.push({ sessionId: id, eventId, atMs: startMs + t, kind });
    if (id % 8) {
      for (let j = 1; j <= 75; j++) {
        const t = j === 1 ? duration - 1 : pick(duration);
        add(j, t);
        if (j % 7 === 0) add(j, t);
        if (j % 9 === 0) add(j, (t + 60000) % duration);
        if (j % 10 === 0) add(j, t, 'gift');
        if (j === 1) for (let x = 0; x < id * 9; x++) add(j, t);
      }
      add(1, duration);
      add(1, -1);
    }
    events.push(...rows.reverse());
    // 不调用统计器来求期望值。逐对比较同号记录，再逐段直接按半开区间取数。
    const valid = rows.filter(r => r.atMs >= startMs && r.atMs < startMs + duration);
    const kept = valid.filter((r, i) => valid.findIndex(o => o.eventId === r.eventId) === i
      && valid.every(o => o.eventId !== r.eventId || (o.atMs === r.atMs && o.kind === r.kind)));
    const direct = list => Array.from({ length: 315 }, (_, i) =>
      list.filter(r => r.atMs >= startMs + 60000 * i && r.atMs < startMs + 60000 * (i + 1)).length);
    expected.push([direct(valid), direct(kept)]);
  }
  const get = load({ spans: Object.freeze(spans.reverse()), events: Object.freeze(events) });
  assert.match(get('balance').textContent, /6888 行 = 计入 1680 \+ 重复 4256 \+ 冲突 896 \+ 场外 56/);
  let bars = 0;
  for (const [i, [raw, net]] of expected.entries()) {
    get('choices').children[i].click();
    const peak = Math.max(...net);
    assert.equal(get('peak').textContent, peak ? peak + ' 次' : '无峰值');
    const step = Math.max(1, Math.floor((peak + 3) / 4));
    const netLimit = Math.max(1, Math.floor((peak + step - 1) / step)) * step;
    const sharedLimit = Math.max(1, Math.floor((Math.max(...raw) + 3) / 4)) * 4;
    for (let start = 0; start < net.length; start += 12) {
      if (start) get('next').click();
      for (const solo of [false, true]) {
        const limit = solo ? netLimit : sharedLimit;
        assert.equal(get('legend-raw').hidden, solo);
        assert.equal(+chartLabels(get, '').at(-1).textContent, limit);
        assert.deepEqual(chartLabels(get, 'value').map(t => +t.textContent), net.slice(start, start + 12));
        for (const [cls, values] of [['raw-bar', solo ? [] : raw], ['net-bar', net]]) {
          const actual = trendBars(get, cls);
          const target = values.slice(start, start + 12);
          assert.equal(actual.length, target.length);
          actual.forEach(({ attrs }, j) => {
            const h = +attrs.height;
            assert.ok(h >= 0 && h <= 144 && Math.abs(h * limit - 144 * target[j]) < 1e-9);
            bars++;
          });
        }
        get('net-only').click();
      }
    }
  }
  assert.equal(bars, 30240);
});

test('单柱开关使用固定名称、原生按钮、按下状态和高对比标记，标明整场刻度和明细范围', () => {
  assert.match(html, /<button id="net-only" type="button" aria-label="只看校正后" aria-pressed="false" aria-controls="chart legend-raw chart-scale" aria-describedby="chart-scale" hidden>只看校正后<\/button>/);
  assert.match(html, /两种图都从零起，各页刻度一致。换场保留图表模式/);
  assert.match(css, /#net-only\[aria-pressed="true"\]::before/);
  assert.match(css, /forced-colors: active[\s\S]*#net-only\[aria-pressed="true"\] \{ border: 3px double Highlight/);
  const get = load();
  get('net-only').click();
  assert.match(get('feedback').textContent, /场次 01.*只看校正后.*逐分钟表保留校正前后数据/);
  assert.equal(get('chart').children[0].attrs['aria-hidden'], 'true');
  assert.equal(get('chart').children[0].attrs.focusable, 'false');
  assert.equal(get('minute-rows').children[1].children[1].textContent, '24');
});

test('同样的校正和峰值在五个不同起点各有准确横轴，时间与逐分钟表一致', () => {
  const base = Date.UTC(2026, 11, 31, 15, 59);
  const pictures = new Set();
  for (const [delay, suffix] of [[0, ''], [1, ':00.001'], [33000, ':33'], [33987, ':33.987'], [59999, ':59.999']]) {
    const startMs = base + delay;
    const spans = [{ id: 1, startMs, endMs: startMs + 120000 }];
    const events = [0, 0, 59999, 60000, 60000, 60000, 60001].map((t, i) =>
      ({ sessionId: 1, eventId: Math.max(i, 1), atMs: startMs + t, kind: 'chat' }));
    const get = load({ spans, events });
    const times = chartLabels(get).map(e => e.textContent);
    assert.deepEqual(times, ['23:59' + suffix, '00:00' + suffix]);
    assert.deepEqual(chartLabels(get, 'tick-date').map(e => e.textContent), ['12-31', '01-01']);
    const rows = get('minute-rows').children;
    assert.ok(rows.every((r, i) => r.children[0].textContent.includes(times[i])));
    assert.deepEqual(rows.map(r => r.children.slice(1).map(c => c.textContent)), [['3', '2', '1'], ['4', '4', '0']]);
    assert.equal(get('peak-at').textContent, times[1]);
    assert.equal(get('count').textContent, '6 次');
    assert.equal(get('window-count').textContent, '5 次');
    assert.match(get('trend-period').textContent, /2026-12-31 23:59.*2027-01-01 00:01.*UTC\+08:00.*不含终点/);
    pictures.add(JSON.stringify(get('chart').children[0]));
  }
  assert.equal(pictures.size, 5);
});

test('内置跨日与 30 秒尾段清晰标注，切场、重放定位和连续峰值跨页不留旧说明', () => {
  const get = load();
  const period = () => get('trend-period').textContent;
  assert.match(period(), /2026-06-12 23:56:00 – 2026-06-13 00:07:30.*第 12 段仅 30 秒/);
  assert.match(get('feedback').textContent, /第 12 段仅 30 秒/);
  assert.deepEqual(chartLabels(get, 'tick-date').map(t => t.textContent), ['06-12', '06-13']);
  assert.deepEqual(chartLabels(get).slice(3, 5).map(t => t.textContent), ['23:59', '00:00']);
  const original = get('chart').children[0];
  get('correction-actions').children[0].click();
  assert.equal(get('chart').children[0], original);
  assert.match(get('feedback').textContent, /第 2 段.*重复 18 行/);
  get('choices').children[1].click();
  assert.equal(chartLabels(get, 'tick-date').length, 0);
  const [left, right] = get('window-parts').children;
  for (const [button, expected] of [[right, '18:42'], [left, '18:30'], [right, '18:42']]) {
    get('chart').scrollLeft = 200;
    button.click();
    assert.equal(get('chart').scrollLeft, 0);
    assert.equal(chartLabels(get)[0].textContent, expected);
    assert.ok(period().includes(expected + ':00'));
    assert.doesNotMatch(period(), /第 12 段仅|06-12/);
    assert.equal(get('window-count').textContent, '17 次');
  }
  get('choices').children[2].click();
  assert.equal(chartLabels(get).length, 6);
  assert.doesNotMatch(period(), /仅|18:42/);
  assert.equal(get('peak').textContent, '无峰值');
  get('choices').children[0].click();
  assert.equal(get('trend-period').children.length, 1);
  assert.equal(get('trend-period').children[0].tag, 'strong');
});

test('跨页只剩 1 毫秒时的峰值、重复与跨页冲突归属不变，按原始段号核对', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 48, 0, 999);
  const e = (id, t) => ({ sessionId: 1, eventId: id, atMs: startMs + t, kind: 'gift' });
  const spans = [{ id: 1, startMs, endMs: startMs + 720001 }];
  const events = [e(1, 0), e(2, 719999), e(2, 720000), e(3, 720000), e(3, 720000), e(4, 720000), e(5, 720001)];
  const get = load({ spans, events });
  const period = () => get('trend-period').textContent;
  assert.doesNotMatch(period(), /仅/);
  assert.match(period(), /23:48:00\.999 – 2027-01-01 00:00:00\.999/);
  assert.equal(get('count').textContent, '3 次');
  assert.equal(get('window-count').textContent, '2 次');
  assert.equal(get('peak-at').textContent, '00:00:00.999');
  get('jump').click();
  assert.equal(chartLabels(get).length, 1);
  assert.equal(chartLabels(get)[0].textContent, '00:00:00.999');
  assert.match(period(), /2027-01-01 00:00:00\.999 – 00:00:01 .*第 13 段仅 0\.001 秒/);
  assert.match(get('feedback').textContent, /第 13 段仅 0\.001 秒/);
  assert.deepEqual(get('minute-rows').children[0].children.slice(1).map(td => td.textContent), ['4', '2', '2']);
  assert.equal(chartLabels(get, 'value')[0].textContent, '2');
  const [replay, conflict] = get('correction-actions').children;
  conflict.click();
  assert.equal(chartLabels(get)[11].textContent, '23:59:00.999');
  assert.doesNotMatch(period(), /仅/);
  replay.click();
  assert.match(period(), /第 13 段仅 0\.001 秒/);
  assert.match(get('feedback').textContent, /第 13 段.*重复 1 行，冲突 1 行/);
  assert.equal(get('minute-rows').children[0].children[0].focused, true);
});

test('缺少时间轴、错位或缺尾段时改用全场段号，保留校正数据和峰值跳转', () => {
  const current = require('./stats.js');
  const span = { id: 1, startMs: 1234, endMs: 721235 };
  const sample = {
    spans: [span],
    events: [1, 1].map(eventId => ({ sessionId: 1, eventId, atMs: span.startMs, kind: 'chat' }))
  };
  const modified = edit => ({
    ...current,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      edit(result.sessions[0].minutes);
      return result;
    }
  });
  for (const stats of [null, modified(m => { m[1].endMs--; }), modified(m => { m.pop(); })]) {
    const get = load(sample, stats, stats ? undefined : 'trend-axis.js');
    assert.match(get('trend-period').textContent, /时间轴暂不可用.*仅显示段号.*版本/);
    assert.equal(chartLabels(get)[0].textContent, '#1');
    assert.equal(chartLabels(get)[11].textContent, '#12');
    assert.equal(get('count').textContent, '1 次');
    assert.equal(get('window-count').textContent, '1 次');
    get('correction-actions').children[0].click();
    assert.match(get('feedback').textContent, /第 1 段.*重复 1 行/);
  }
  const get = load(undefined, undefined, 'trend-axis.js');
  get('choices').children[1].click();
  get('jump').click();
  assert.equal(chartLabels(get)[0].textContent, '#13');
  assert.equal(chartLabels(get)[11].textContent, '#24');
  assert.match(get('feedback').textContent, /时间轴暂不可用.*2 段并列/);
  assert.doesNotMatch(get('feedback').textContent, /。。/);
  assert.equal(get('window-count').textContent, '17 次');
});

test('精确时刻单行完整显示，12 列错行并与校正前后两柱对齐，文字宽度和引线保留间隔', () => {
  for (const delay of [33000, 33987, 59999]) {
    const startMs = Date.UTC(2026, 11, 31, 15, 54) + delay;
    const get = load({ spans: [{ id: 1, startMs, endMs: startMs + 12 * 60000 }], events: [] });
    const svg = get('chart').children[0];
    const [, , width, height] = svg.attrs.viewBox.split(' ').map(Number);
    const ticks = chartLabels(get);
    const bars = svg.children.filter(n => n.tag === 'rect');
    const guides = svg.children.filter(n => n.attrs.class === 'tick-guide');
    assert.equal(ticks.length, 12);
    assert.equal(guides.length, 12);
    assert.equal(bars.length, 24);
    assert.equal(svg.attrs.class, 'precise');
    assert.equal(svg.attrs['aria-hidden'], 'true');
    assert.equal(svg.attrs.focusable, 'false');
    const dates = chartLabels(get, 'tick-date');
    assert.deepEqual(dates.map(d => d.attrs.x), [ticks[0].attrs.x, ticks[6].attrs.x]);
    for (const d of dates) {
      assert.ok(+d.attrs.y > +ticks[1].attrs.y + 18 && +d.attrs.y + 6 < height);
    }
    for (let i = 0; i < ticks.length; i++) {
      const a = ticks[i].attrs;
      const x = +a.x;
      const y = +a.y;
      const half = +a.textLength / 2;
      assert.equal(a.lengthAdjust, 'spacingAndGlyphs');
      assert.equal(half, delay === 33000 ? 32 : 48);
      assert.ok(x - half >= 0 && x + half < width && y + 6 < height);
      assert.equal(x, (+bars[2 * i].attrs.x + +bars[2 * i + 1].attrs.x + +bars[2 * i].attrs.width) / 2);
      assert.equal(guides[i].attrs.x1, a.x);
      assert.equal(guides[i].attrs.x2, a.x);
      assert.ok(+guides[i].attrs.y2 <= y - 16);
      if (i > 0) {
        assert.ok(Math.abs(y - +ticks[i - 1].attrs.y) >= 20);
        assert.ok(x - half - +ticks[i - 1].attrs.x >= 16);
      }
      if (i > 1) {
        assert.equal(ticks[i - 2].attrs.y, a.y);
        assert.ok(x - +ticks[i - 2].attrs.x - 2 * half >= 30);
      }
    }
  }
});

test('趋势图的可访问说明、精确表格和高对比引线完整，毫秒尾段不泄露事件字段', () => {
  assert.match(html, /id="chart" tabindex="0" role="region" aria-describedby="trend-period chart-scale" aria-label="[^"]*逐分钟核对/);
  assert.match(html, /id="feedback" role="status" aria-atomic="true"/);
  assert.match(html, /趋势图横轴标出每段起点.*短尾段/);
  assert.match(css, /#chart \{ overflow-x: auto/);
  assert.match(css, /#chart svg\.precise \{ min-width: 52rem/);
  assert.match(css, /forced-colors: active[\s\S]*\.tick-date \{ fill: CanvasText; \}[\s\S]*\.tick-guide \{ stroke: CanvasText/);
  const e = { sessionId: 1, eventId: 956718, atMs: 1, kind: 'chat' };
  const get = load({ spans: [{ id: 1, startMs: 1, endMs: 2 }], events: [e, e, { ...e, extra: '合成附注' }] });
  assert.equal(chartLabels(get)[0].textContent, '08:00:00.001');
  assert.equal(chartLabels(get, 'value')[0].textContent, '1');
  assert.match(get('feedback').textContent, /08:00:00\.001 – 08:00:00\.002.*第 1 段仅 0\.001 秒/);
  assert.match(get('minute-rows').textContent, /08:00:00\.001 – 08:00:00\.002/);
  assert.doesNotMatch(JSON.stringify(['chart', 'trend-period', 'feedback'].map(get)), /eventId|atMs|956718|合成附注|NaN|Infinity|undefined/);
});

test('48 小时长场分页及反复切换保持刻度上限与柱高比例，恢复整分时清除引线和尾段', () => {
  const startMs = 33987;
  const duration = 2880 * 60000 - 1;
  const spans = [{ id: 1, startMs, endMs: startMs + duration }, { id: 2, startMs: 60000, endMs: 120000 }];
  const events = [0, duration - 1, duration - 1].map((d, i) =>
    ({ sessionId: 1, eventId: i + 1, atMs: startMs + d, kind: 'gift' }));
  const get = load({ spans, events });
  const bars = () => get('chart').children[0].children.filter(n => n.tag === 'rect');
  const guides = () => get('chart').children[0].children.filter(n => n.attrs.class === 'tick-guide');
  const [first, second] = get('choices').children;
  for (let i = 0; i < 12; i++) {
    first.click();
    const height = +bars()[1].attrs.height;
    get('jump').click();
    assert.equal(get('chart').children.length, 1);
    assert.equal(chartLabels(get).length, 12);
    assert.equal(guides().length, 12);
    assert.equal(+bars()[23].attrs.height, 2 * height);
    assert.match(get('trend-period').textContent, /第 2880 段仅 59\.999 秒/);
    assert.equal(chartLabels(get)[11].textContent, get('peak-at').textContent);
    second.click();
    assert.equal(chartLabels(get).length, 1);
    assert.equal(chartLabels(get)[0].textContent, '08:01');
    assert.equal(guides().length, 0);
    assert.equal(get('trend-period').children.length, 0);
    assert.equal(get('chart').children[0].attrs.class, '');
  }
});

test('单段时间缺失或错位时整页保留，受影响的表格和峰值不显示未经核实的时刻', () => {
  const current = require('./stats.js');
  const span = { id: 1, startMs: 1234, endMs: 721235 };
  const sample = {
    spans: [span],
    events: [1, 1].map(eventId => ({ sessionId: 1, eventId, atMs: span.startMs, kind: 'chat' }))
  };
  for (const [index, edit] of [
    [1, b => { delete b.endMs; }], [1, b => { b.endMs--; }], [11, b => { delete b.endMs; }],
    [0, b => { delete b.startMs; }], [0, b => { b.startMs++; }]
  ]) {
    const get = load(sample, {
      ...current,
      summarize(spans, events) {
        const result = current.summarize(spans, events);
        edit(result.sessions[0].minutes[index]);
        return result;
      }
    });
    assert.equal(get('review').hidden, false);
    assert.match(get('trend-period').textContent, /仅显示段号/);
    assert.equal(get('jump').attrs['aria-disabled'], 'true');
    assert.match(get('peak-hint').textContent, /暂停峰值定位/);
    assert.equal(get('peak-return').hidden, true);
    assert.doesNotMatch(get('finding').textContent, /原峰|仍为峰值|按分钟表重算/);
    get('minute-details').open = false;
    get('jump').click();
    assert.equal(get('minute-details').open, false);
    assert.match(get('minute-rows').children[index].children[0].textContent, /时间待核对/);
    assert.match(get('minute-rows').children[2].children[0].textContent, /08:02:01\.234 – 08:03:01\.234/);
    assert.equal(get('count').textContent, '1 次');
    assert.equal(get('peak').textContent, '1 次');
    if (index === 0) {
      assert.equal(get('peak-at').textContent, '时间待核对');
      assert.match(get('finding').textContent, /第 1 段.*时间待核对/);
    } else {
      assert.equal(get('peak-at').textContent, '08:00:01.234');
    }
    get('next').click();
    assert.equal(chartLabels(get)[0].textContent, '08:12:01.234');
    assert.match(get('trend-period').textContent, /第 13 段仅 0\.001 秒/);
    get('previous').click();
    assert.match(get('trend-period').textContent, /仅显示段号/);
    assert.doesNotMatch(get('trend-period').textContent, /仅 0\.001 秒/);
  }
});

test('原存档与复盘页的内嵌脚本均可解析', () => {
  for (const name of ['archive.html', 'reports.html']) {
    const scripts = [...read('../' + name).matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.equal(scripts.length, 1);
    for (const m of scripts) new vm.Script(m[1]);
  }
});

test('首场连续 60 秒多计入跨界的 12 次，原峰值和原总量不变', () => {
  const get = load();
  assert.equal(get('peak').textContent, '18 次');
  assert.equal(get('window-count').textContent, '30 次');
  assert.equal(get('window-diff').textContent, '比固定分段峰值多 12 次');
  assert.match(get('window-period').textContent, /2026-06-13 00:03:30 – 00:04:30 · UTC\+08:00 · 不含终点/);
  assert.match(get('feedback').textContent, /连续 60 秒峰值 30 次/);
  assert.equal(get('count').textContent, '96 次');
  assert.equal(get('window-return').hidden, false);
  const [a, b] = get('window-parts').children;
  assert.equal(a.tag, 'button');
  assert.equal(a.type, 'button');
  assert.equal(a.attrs['aria-controls'], 'minute-details');
  assert.equal(a.textContent, '查看第 8 段 · 窗内 12 次');
  assert.equal(b.textContent, '查看第 9 段 · 窗内 18 次');
  assert.match(html, /id="window-return" href="#window-panel"/);
  assert.match(html, /id="window-panel" tabindex="-1" aria-labelledby="window-title"/);
});

test('第 12 与 13 段跨页贡献，可从收起状态定位至对应行并往返', () => {
  const get = load();
  get('choices').children[1].click();
  assert.equal(get('window-count').textContent, '17 次');
  assert.match(get('window-period').textContent, /18:41:30 – 18:42:30/);
  const [left, right] = get('window-parts').children;
  for (const [button, row, index, count] of [[right, 0, 13, 9], [left, 11, 12, 8], [left, 11, 12, 8]]) {
    get('minute-details').open = false;
    button.click();
    assert.equal(get('minute-details').open, true);
    const heading = get('minute-rows').children[row].children[0];
    assert.equal(heading.tabIndex, -1);
    assert.equal(heading.focused, true);
    assert.ok(heading.textContent.includes('第 ' + index + ' 段'));
    assert.ok(heading.textContent.includes('窗内 ' + count + ' 次'));
  }
  assert.equal(get('window-parts').children[0], left);
  get('jump').click();
  assert.equal(get('minute-rows').children.filter(r => r.className === 'maximum').length, 2);
});

test('连续窗口跨日到毫秒，核对贡献不等于整段，空场清除旧标记', () => {
  const begin = Date.UTC(2026, 5, 12, 15, 59);
  const get = load({
    spans: [{ id: 1, startMs: begin, endMs: begin + 120000 },
      { id: 2, startMs: begin, endMs: begin + 60000 }],
    events: [0, 59500, 60500, 61000].map((offset, i) =>
      ({ atMs: begin + offset, sessionId: 1, eventId: i + 1, kind: 'chat' }))
  });
  assert.equal(get('window-count').textContent, '3 次');
  assert.match(get('window-period').textContent, /06-12 23:59:01\.001 – 2026-06-13 00:00:01\.001/);
  const row = get('minute-rows').children[0].children;
  assert.match(row[0].textContent, /窗内 1 次/);
  assert.equal(row[2].textContent, '2');
  get('choices').children[1].click();
  assert.equal(get('window-count').textContent, '无峰值');
  assert.equal(get('window-diff').textContent, '');
  assert.equal(get('window-parts').children.length, 0);
  assert.equal(get('window-parts').hidden, true);
  assert.equal(get('window-return').hidden, true);
  assert.ok(!get('minute-rows').textContent.includes('窗内'));
  assert.ok(!get('feedback').textContent.includes('23:59:01.001'));
});

function absentWindows() {
  const startMs = Date.UTC(2026, 11, 31, 15, 59);
  const spans = [1, 2, 3, 4, 5, 6, 7].map(id => ({
    id, startMs, endMs: startMs + (id === 6 ? 59999 : 120000)
  }));
  const row = (sessionId, offset, eventId = 1, kind = 'chat') =>
    ({ sessionId, atMs: startMs + offset, eventId, kind });
  const events = [
    row(2, 0), row(2, 60000), row(3, -1), row(3, 120000), row(4, 0, 0),
    row(5, 0), row(5, 0), row(5, 0, 1, 'gift'), row(5, 120000), row(5, 1, 0),
    row(6, 0), row(7, 0), row(7, 0), row(8, 1)
  ];
  return { spans: spans.reverse(), events: events.reverse() };
}

test('同刻五场零计入，连续峰面板及选场播报分别解释输入、过滤与整组冲突', () => {
  const get = load(absentWindows());
  const reasons = [
    /本场没有输入行，计入 0 次/,
    /本场 2 行有效记录因 1 组编号冲突全部排除，计入 0 次/,
    /本场输入 2 行，场外 2 行。没有场内有效记录，计入 0 次/,
    /本场输入 1 行，格式无效 1 行。没有场内有效记录，计入 0 次/,
    /本场输入 5 行，格式无效 1 行、场外 1 行。剩余 3 行有效记录因 1 组编号冲突全部排除，计入 0 次/
  ];
  assert.match(get('balance').textContent, /14 行 = 计入 2 \+ 重复 1 \+ 冲突 5 \+ 场外 3 \+ 无效 2 \+ 无归属 1/);
  assert.match(get('overview-title').textContent, /12 分 59\.999 秒/);
  for (let i = 0; i < reasons.length; i++) {
    get('choices').children[6].click();
    assert.equal(get('window-count').textContent, '1 次');
    assert.match(get('window-audit').textContent, /重复 1 行/);
    rowButton(get, 'opening', i).click();
    const reason = get('window-period').textContent;
    assert.match(reason, reasons[i]);
    assert.equal(get('feedback').textContent.split(reason).length, 2);
    assert.equal(get('rate').textContent, '0.00 次');
    assert.equal(get('window-count').textContent, '无峰值');
    assert.equal(get('window-parts').children.length, 0);
    assert.equal(get('window-return').hidden, true);
    for (const id of ['window-diff', 'window-audit']) assert.equal(get(id).textContent, '');
    assert.doesNotMatch(get('feedback').textContent, /校正后无互动|窗内|无归属/);
  }
});

test('完整场仍有计入却缺少连续峰时暂停结论，保留固定峰和其他场次', () => {
  const stats = require('./stats.js');
  const get = load(undefined, {
    ...stats,
    summarize(...args) {
      const result = stats.summarize(...args);
      result.sessions[0].windowPeak = null;
      result.sessions[0].windowAudit = null;
      return result;
    }
  });
  assert.equal(get('count').textContent, '96 次');
  assert.equal(get('peak').textContent, '18 次');
  assert.equal(get('window-count').textContent, '待核对');
  assert.match(get('feedback').textContent, /连续 60 秒峰值待核对/);
  assert.doesNotMatch(get('window-period').textContent, /无峰值|无互动|计入 0 次/);
  get('jump').click();
  assert.equal(get('minute-rows').children[8].children[0].focused, true);
  get('choices').children[1].click();
  assert.equal(get('window-count').textContent, '17 次');
});

// 只替换全场连续峰和窗内明细。旧窗自身能对账，但可能已经不是全场最早的最高窗。
function withEarlierWindow(earlier) {
  const stats = require('./stats.js');
  return {
    ...stats,
    summarize(spans, events) {
      const result = stats.summarize(spans, events);
      const prior = stats.summarize(spans, earlier).sessions[0];
      result.sessions[0].windowPeak = prior.windowPeak;
      result.sessions[0].windowAudit = prior.windowAudit;
      return result;
    }
  };
}

function expectWindowPaused(get, message) {
  assert.equal(get('review').hidden, false);
  assert.equal(get('window-count').textContent, '待核对');
  const reason = get('window-period').textContent;
  assert.match(reason, message);
  assert.doesNotMatch(reason, /UTC|无峰值|无互动/);
  assert.equal(get('feedback').textContent.split(reason).length, 2);
  assert.doesNotMatch(get('feedback').textContent, /连续 60 秒峰值 \d+ 次|窗内校正前/);
  for (const id of ['window-return', 'window-parts', 'window-audit', 'window-conflicts']) {
    assert.equal(get(id).hidden, true);
  }
  for (const id of ['window-parts', 'window-diff', 'window-audit']) assert.equal(get(id).textContent, '');
  assert.doesNotMatch(get('minute-rows').textContent, /窗内/);
}

test('混用旧版连续峰，窗内对账正确仍低于另一段时，只暂停连续峰', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  const spans = [{ id: 1, startMs, endMs: startMs + 120000 }];
  const events = [0, 0, 60000, 60000, 60000, 120000].map((offset, i) => ({
    sessionId: 1, atMs: startMs + offset, eventId: Math.max(i, 1), kind: 'chat'
  }));
  const valid = load({ spans, events });
  assert.equal(valid('window-count').textContent, '3 次');
  assert.match(valid('window-period').textContent, /^2027-01-01 00:00:00 – 00:01:00/);
  const get = load({ spans, events }, withEarlierWindow(events.slice(0, 2)));
  expectWindowPaused(get, /第 2 段.*至少.*3 次/);
  assert.equal(get('peak').textContent, '3 次');
  assert.equal(get('rate').textContent, '2.00 次');
  assert.match(get('balance').textContent, /6 行 = 计入 4 \+ 重复 1 \+ 冲突 0 \+ 场外 1/);
  get('jump').click();
  assert.equal(get('minute-rows').children[1].children[0].focused, true);
  get('correction-actions').children[0].click();
  assert.equal(get('minute-rows').children[0].children[0].focused, true);
});

test('混用相同次数的较晚窗口时，已有更早的完整分段能达到该值', () => {
  const spans = [{ id: 1, startMs: 0, endMs: 180000 }];
  const events = [120000, 0].map((atMs, i) => ({ sessionId: 1, atMs, eventId: i + 1, kind: 'gift' }));
  const get = load({ spans, events }, withEarlierWindow(events.slice(0, 1)));
  expectWindowPaused(get, /第 1 段.*更早/);
  assert.equal(get('peak').textContent, '1 次');
  assert.match(get('jump').textContent, /1\/2/);
  get('jump').click();
  assert.equal(get('minute-rows').children[0].children[0].focused, true);
  get('jump').click();
  assert.equal(get('minute-rows').children[2].children[0].focused, true);
});

test('连续窗已完全覆盖 1 毫秒尾段时，贡献不能少计，即使表面峰高超过固定峰', () => {
  const spans = [{ id: 1, startMs: 0, endMs: 60001 }];
  const events = [1, 2, 60000, 60000].map((atMs, i) => ({
    sessionId: 1, atMs, eventId: i + 1, kind: 'sc'
  }));
  const get = load({ spans, events }, withEarlierWindow(events.slice(0, 3)));
  expectWindowPaused(get, /完整覆盖.*第 2 段/);
  assert.equal(get('peak').textContent, '2 次');
  assert.equal(get('count').textContent, '4 次');
  assert.equal(load({ spans, events })('window-count').textContent, '4 次');
});

test('同刻跨年的两个长场从三个入口切换，已否决的旧窗不再读取明细或串到下一场', () => {
  const stats = require('./stats.js');
  const startMs = Date.UTC(2026, 11, 31, 15, 48);
  const spans = [1, 2].map(id => ({ id, startMs, endMs: startMs + 720001 }));
  const events = [[0, 1], [0, 1], [720000, 2], [720000, 3], [720000, 4], [0, 5], [720000, 5]]
    .flatMap(([d, n]) => spans.map(({ id }) => ({
      sessionId: id, eventId: 841200 + n, atMs: startMs + d, kind: 'gift'
    })));
  const oldPeak = stats.summarize(spans, events.slice(0, 4)).sessions[0].windowPeak;
  for (const skip of [undefined, 'peak-comparison.js', 'window-absence.js', 'window-audit.js', 'trend-axis.js']) {
    let reads = 0;
    const get = load({ spans, events }, {
      ...stats,
      summarize(...args) {
        const result = stats.summarize(...args);
        const s = result.sessions[0];
        s.windowPeak = oldPeak;
        Object.defineProperty(s, 'windowAudit', { get() { reads++; assert.fail('旧窗已被否决'); } });
        return result;
      }
    }, skip);
    expectWindowPaused(get, /第 13 段.*至少.*3 次/);
    assert.match(get('balance').textContent, /14 行 = 计入 8 \+ 重复 2 \+ 冲突 4/);
    get('opening-fixed').click();
    get('halves-details').open = true;
    for (const source of ['choices', 'opening', 'halves']) {
      const select = i => (source === 'choices' ? get('choices').children[i] : rowButton(get, source, i)).click();
      select(1);
      assert.equal(get('window-count').textContent, '3 次');
      assert.match(get('window-period').textContent, /23:59:00\.001 – 2027-01-01 00:00:00\.001/);
      get('window-parts').children[0].click();
      assert.equal(get('minute-rows').children[0].children[0].focused, true);
      assert.match(get('minute-rows').textContent, /第 13 段.*窗内 3 次/);
      select(0);
      expectWindowPaused(get, /第 13 段.*至少.*3 次/);
      get('minute-details').open = false;
      get('jump').click();
      assert.equal(get('minute-details').open, true);
      assert.equal(get('minute-rows').children[0].children[0].focused, true);
      assert.match(get('minute-rows').textContent, /第 13 段.*整段重复 0 行，冲突 1 行/);
      get('net-only').click();
      get('previous').click();
      assert.doesNotMatch(get('minute-rows').textContent + get('feedback').textContent, /窗内|84120|undefined/);
    }
    assert.equal(reads, 0);
  }
});

test('缺少连续峰核对组件只暂停正峰，空场、短场、全冲突和固定峰仍可核对', () => {
  const get = load(absentWindows(), undefined, 'window-consistency.js');
  const choices = get('choices').children;
  for (const [index, expected] of [[0, /没有输入/], [1, /全部排除/], [5, /不足 60 秒/]]) {
    choices[6].click();
    expectWindowPaused(get, /缺少连续峰核对组件.*同一版本/);
    get('jump').click();
    assert.equal(get('minute-rows').children[0].children[0].focused, true);
    choices[index].click();
    assert.match(get('window-period').textContent, expected);
    assert.doesNotMatch(get('feedback').textContent, /缺少连续峰核对组件/);
  }
});

function crossPageConflicts() {
  const startMs = Date.UTC(2026, 11, 31, 15, 48);
  const spans = [1, 2, 3, 4, 5].map(id => ({
    id, startMs, endMs: startMs + (id === 4 ? 59999 : 720001)
  }));
  const events = [[1, 0], [1, 0], [1, 720000], [1, 720001], [2, 0], [2, 0], [4, 0], [4, 1], [5, 720001]]
    .map(([sessionId, offset]) => ({ sessionId, eventId: 879123, atMs: startMs + offset, kind: 'gift' }));
  return { spans, events };
}

test('跨年末毫秒形成全场冲突，三处选场与分段核对共用结论，短场优先解释观察时长', () => {
  const get = load(crossPageConflicts());
  const link = get('window-conflicts');
  assert.match(get('opening-summary').textContent, /4 行校正为 1 次 \/ 20 分钟.*冲突 2 行.*多计 1 次/);
  get('opening-fixed').click();
  get('halves-details').open = true;
  assert.match(get('halves-summary').textContent, /固定 4 场.*减少 1 次/);
  const choices = get('choices').children;
  for (const origin of [choices[0], rowButton(get, 'opening', 0), rowButton(get, 'halves', 0)]) {
    origin.click();
    assert.equal(link.hidden, false);
    assert.equal(get('window-parts').hidden, true);
    const note = get('window-period').textContent;
    assert.match(note, /场外 1 行。剩余 3 行有效记录因 1 组编号冲突全部排除/);
    assert.equal(get('feedback').textContent.split(note).length, 2);
    assert.equal(get('peak-tail').hidden, true);
    assert.equal(get('correction-actions').children.length, 1);
    const action = get('correction-actions').children[0];
    for (const [index, n] of [[1, 2], [13, 1], [1, 2]]) {
      get('minute-details').open = false;
      action.click();
      assert.equal(get('minute-details').open, true);
      const heading = get('minute-rows').children[0].children[0];
      assert.equal(heading.focused, true);
      assert.ok(heading.textContent.startsWith('第 ' + index + ' 段'));
      if (index === 13) assert.match(get('trend-period').textContent, /第 13 段仅 0\.001 秒/);
      assert.ok(get('feedback').textContent.includes('冲突 ' + n + ' 行'));
      assert.equal(get('window-period').textContent, note);
      assert.doesNotMatch(get('minute-rows').textContent, /窗内/);
    }
    for (const i of [3, 1, 2, 4]) {
      choices[i].click();
      assert.equal(link.hidden, true);
      assert.doesNotMatch(get('window-period').textContent, /编号冲突/);
      if (i === 3) {
        assert.equal(get('window-count').textContent, '无完整窗口');
        assert.match(get('window-period').textContent, /不足 60 秒/);
        assert.match(get('correction-actions').textContent, /冲突 2 行/);
      }
    }
  }
});

test('无峰原因以文字关联连续峰面板，冲突链接只在有分段操作时可用', () => {
  assert.match(html, /id="window-panel"[^>]*aria-describedby="window-count window-period"/);
  assert.match(html, /id="window-conflicts" href="#correction-panel" hidden>核对冲突分段<\/a>/);
  assert.match(html, /id="correction-panel" tabindex="-1" aria-labelledby="correction-title"/);
  assert.match(html, /无归属行只在合计列出。零计入无法证明没有发生互动/);
  assert.match(css, /#window-panel > div[^}]*overflow-wrap: anywhere/);
  assert.match(css, /#window-conflicts:not\(\[hidden\]\)[^}]*min-height: 2\.5rem[^}]*overflow-wrap: anywhere/);
  for (const skip of ['correction-panel.js', 'window-audit.js', 'trend-axis.js', 'peak-comparison.js', 'peak-index.js']) {
    const get = load(crossPageConflicts(), undefined, skip);
    assert.equal(get('window-conflicts').hidden, skip === 'correction-panel.js');
    assert.match(get('window-period').textContent, /3 行有效记录因 1 组编号冲突/);
    get('next').click();
    assert.match(get('range').textContent, /第 13–13 段/);
    get('choices').children[1].click();
    assert.equal(get('window-count').textContent, '1 次');
    assert.equal(get('window-conflicts').hidden, true);
  }
});

test('分母、分类、异页时间或冲突明细无法核实时不再报告全冲突或空场', () => {
  const stats = require('./stats.js');
  for (const edit of [
    s => { s.stats.durationMs = 59999; }, s => { s.stats.kinds.chat = 1; },
    s => { s.stats.conflictGroups++; }, s => { s.stats.outside++; },
    s => { s.minutes[12].endMs++; }, s => { delete s.minutes[12].conflicts; }
  ]) {
    const get = load(crossPageConflicts(), {
      ...stats,
      summarize(...args) {
        const result = stats.summarize(...args);
        edit(result.sessions[0]);
        return result;
      }
    });
    assert.equal(get('review').hidden, false);
    assert.equal(get('window-count').textContent, '待核对');
    assert.equal(get('window-conflicts').hidden, true);
    assert.doesNotMatch(get('window-period').textContent, /无互动|无峰值|不足 60 秒|全部排除|没有输入行/);
    get('choices').children[2].click();
    assert.equal(get('window-count').textContent, '无峰值');
    assert.match(get('window-period').textContent, /没有输入行/);
  }
});

test('缺少无峰说明组件时仍识别短场和正峰，完整零值不给推测原因', () => {
  const get = load(absentWindows(), undefined, 'window-absence.js');
  for (const i of [0, 1, 4]) {
    get('choices').children[i].click();
    assert.equal(get('window-count').textContent, '待核对');
    assert.match(get('window-period').textContent, /同一版本/);
    assert.equal(get('window-conflicts').hidden, true);
  }
  get('choices').children[5].click();
  assert.equal(get('window-count').textContent, '无完整窗口');
  assert.match(get('window-period').textContent, /不足 60 秒/);
  get('choices').children[6].click();
  assert.equal(get('window-count').textContent, '1 次');
  assert.match(get('window-audit').textContent, /重复 1 行/);
});

test('空对象和零次伪峰不带出窗口时间、分钟标记或操作，不中断整页', () => {
  const stats = require('./stats.js');
  const sample = absentWindows();
  const fake = { count: 0, startMs: sample.spans[0].startMs, endMs: sample.spans[0].startMs + 60000,
    parts: [{ index: 0, count: 0 }] };
  for (const windowPeak of [{}, fake, { ...fake, count: 1 }, { ...fake, count: 1, parts: [] },
    { ...fake, count: 1, parts: [{ index: 2, count: 1 }] }]) {
    const get = load(sample, {
      ...stats,
      summarize(...args) {
        const result = stats.summarize(...args);
        result.sessions[0].windowPeak = windowPeak;
        return result;
      }
    });
    assert.equal(get('review').hidden, false);
    assert.match(get('window-count').textContent, /待核对|暂无窗口数据/);
    assert.equal(get('window-conflicts').hidden, true);
    assert.equal(get('window-parts').hidden, true);
    assert.equal(get('window-return').hidden, true);
    assert.doesNotMatch(get('minute-rows').textContent, /窗内/);
    assert.doesNotMatch(get('window-period').textContent, /UTC|无互动|没有输入行/);
    get('choices').children[6].click();
    assert.equal(get('window-count').textContent, '1 次');
    get('choices').children[0].click();
    assert.equal(get('window-parts').children.length, 0);
  }
});

test('上限 32 场、10080 段和 50000 行，冲突定位不重扫远端或读取附注', () => {
  const stats = require('./stats.js');
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  const endMs = startMs + 314 * 60000 + 1;
  const spans = Array.from({ length: 32 }, (_, i) => ({ id: i + 1, startMs, endMs }));
  const events = Array.from({ length: 50000 }, (_, i) => ({
    sessionId: i % 32 + 1, eventId: 873421, atMs: i < 31 ? endMs - 1 : startMs, kind: 'gift'
  }));
  const block = { enumerable: true, get() { assert.fail('不应读取附注或事件明细'); } };
  Object.defineProperty(events[0], 'note', { ...block, enumerable: false });
  assert.throws(() => stats.summarize(spans, events.concat(events[0])), RangeError);
  let runs = 0;
  let reads = 0;
  const get = load({ spans, events }, {
    ...stats,
    summarize(...args) {
      runs++;
      const result = stats.summarize(...args);
      for (const s of result.sessions) {
        Object.defineProperty(s, 'events', block);
        Object.defineProperty(s, 'note', block);
        const distant = s.minutes[150];
        Object.defineProperty(s.minutes, 150, { get() { reads++; return distant; } });
      }
      return result;
    }
  });
  assert.equal(get('review').hidden, false);
  assert.match(get('balance').textContent, /50000 行 = 计入 1 \+ 重复 1561 \+ 冲突 48438/);
  assert.match(get('overview-title').textContent, /10048 分 0\.032 秒/);
  for (let i = 0; i < 32; i++) {
    get('choices').children[i].click();
    const note = get('window-period').textContent;
    const before = reads;
    assert.equal(get('window-conflicts').hidden, i === 31);
    if (i < 31) {
      const n = i < 16 ? 1563 : 1562;
      assert.equal(note, '本场 ' + n + ' 行有效记录因 1 组编号冲突全部排除，计入 0 次');
      const actions = get('correction-actions').children;
      assert.equal(actions.length, 1);
      actions[0].click();
      actions[0].click();
      assert.match(get('range').textContent, /第 313–315 段/);
      assert.equal(get('minute-rows').children[2].children[0].focused, true);
    } else {
      assert.equal(get('window-count').textContent, '1 次');
      assert.match(get('window-audit').textContent, /重复 1561 行/);
    }
    get('net-only').click();
    get('opening-choices').children[i % 3].click();
    assert.equal(get('window-period').textContent, note);
    assert.equal(reads, before);
    for (const id of ['window-period', 'feedback', 'window-audit', 'minute-rows', 'correction-actions']) {
      assert.doesNotMatch(get(id).textContent, /873421/);
    }
  }
  assert.equal(runs, 1);
});

test('短场、完整等峰和全部冲突互相切换，零次没有虚假峰时', () => {
  const get = load({
    spans: [1, 2, 3].map(id => ({ id, startMs: 0, endMs: id === 1 ? 59999 : 60000 })),
    events: [1, 2, 3, 3].map((sessionId, i) => ({ sessionId, eventId: 1, atMs: i, kind: 'gift' }))
  });
  assert.equal(get('window-count').textContent, '无完整窗口');
  assert.match(get('window-period').textContent, /不足 60 秒/);
  assert.equal(get('peak').textContent, '1 次');
  get('choices').children[1].click();
  assert.equal(get('window-parts').children.length, 1);
  assert.equal(get('window-diff').textContent, '与固定分段峰值相同');
  get('choices').children[2].click();
  assert.equal(get('window-count').textContent, '无峰值');
  assert.equal(get('window-period').textContent, '本场 2 行有效记录因 1 组编号冲突全部排除，计入 0 次');
  assert.equal(get('window-parts').children.length, 0);
  get('choices').children[0].click();
  assert.equal(get('window-count').textContent, '无完整窗口');
});

test('旧版分场结果缺少窗口字段，保留固定趋势并给出版本提示', () => {
  const previous = {
    summarize(spans, events) {
      const result = require('./stats.js').summarize(spans, events);
      result.sessions = result.sessions.map(({ windowPeak, ...rest }) => rest);
      return result;
    }
  };
  const get = load(undefined, previous);
  assert.equal(get('review').hidden, false);
  assert.equal(get('count').textContent, '96 次');
  assert.equal(get('peak').textContent, '18 次');
  assert.match(get('window-period').textContent, /同一版本/);
  assert.ok(!get('feedback').textContent.includes('无互动'));
  assert.equal(get('window-parts').hidden, true);
  get('choices').children[1].click();
  get('jump').click();
  assert.match(get('range').textContent, /第 13–24 段/);
});

test('相同开场次数、均值、趋势和峰值，区分重放、档内冲突和档后才出现的冲突', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 999);
  const spans = [1, 2, 3].map(id => ({ id, startMs, endMs: startMs + 360000 }));
  const row = (sessionId, eventId, delta) => ({ sessionId, eventId, atMs: startMs + delta, kind: 'chat' });
  const events = [row(1, 1, 111), row(1, 1, 111), row(1, 1, 111),
    row(2, 1, 111), row(2, 2, 222), row(2, 2, 223),
    row(3, 1, 111), row(3, 2, 222), row(3, 2, 222), row(3, 2, 300000)];
  const get = load({ spans, events });
  const summary = () => get('opening-summary').textContent;
  const rows = () => get('opening-rows').children;
  assert.match(summary(), /9 行校正为 3 次 \/ 15 分钟.*0\.20 次.*重复 2 行.*冲突 4 行.*若仅按本档校正.*会多计 1 次/);
  rows().forEach((tr, i) => {
    const [, raw, net, rate, trend, peak] = tr.children;
    assert.equal(raw.text, '3 行');
    assert.equal(net.text, '1 次');
    assert.match(raw.textContent, i === 0 ? /重复 2 行.*冲突 0 行/ : /重复 0 行.*冲突 2 行/);
    assert.match(net.textContent, i === 2 ? /若仅按本档校正.*会多计 1 次/ : /若仅按本档校正.*次数不变/);
    assert.equal(rate.textContent, '0.20 次');
    assert.match(trend.children[0].attrs['aria-label'], /第 1 分钟 1 次.*第 5 分钟 0 次/);
    assert.match(peak.textContent, /1 次.*23:59:59\.999/);
  });
  get('opening-fixed').click();
  assert.match(summary(), /纳入 0 \/ 3 场.*无法计算平均值/);
  assert.doesNotMatch(summary() + get('opening-rows').textContent, /多计|次数不变|重复|冲突|待核对/);
  get('opening-fixed').click();
  assert.match(summary(), /会多计 1 次/);
});

test('相差一毫秒的短场，固定与按档只汇总已纳入场次的排除和多计次数', () => {
  const spans = [600001, 599999, 600000].map((endMs, i) => ({ id: i + 1, startMs: 0, endMs }));
  const events = [[59999, 59999, 600000, 60000, 60000], [299999, 300000, 0, 0, 0]]
    .flatMap((times, i) => times.map((atMs, j) => ({
      sessionId: i + 1, eventId: j < 3 - i ? 1 : 2, atMs, kind: 'chat'
    })));
  const get = load({ spans, events });
  const [one, five, ten] = get('opening-choices').children;
  const summary = () => get('opening-summary').textContent;
  const toggle = get('opening-fixed');
  assert.match(summary(), /8 行校正为 2 次 \/ 15 分钟.*重复 3 行.*冲突 3 行.*会多计 2 次/);
  one.click();
  assert.match(summary(), /5 行校正为 1 次 \/ 3 分钟.*重复 2 行.*冲突 2 行.*会多计 1 次/);
  toggle.click();
  assert.match(summary(), /2 行校正为 0 次 \/ 2 分钟.*0\.00 次.*重复 0 行.*冲突 2 行.*会多计 1 次/);
  const rows = () => get('opening-rows').children;
  assert.equal(rows()[0].children[5].textContent, '无峰值');
  assert.match(rows()[1].textContent, /未纳入对比/);
  assert.doesNotMatch(rows()[1].textContent, /多计|重复|冲突/);
  five.click();
  assert.match(summary(), /4 行校正为 1 次 \/ 10 分钟.*重复 1 行.*冲突 2 行.*会多计 1 次/);
  ten.click();
  assert.match(summary(), /4 行校正为 1 次 \/ 20 分钟.*重复 1 行.*冲突 2 行.*会多计 1 次/);
  toggle.click();
  five.click();
  assert.match(summary(), /纳入 3 \/ 3 场.*重复 3 行.*冲突 3 行.*会多计 2 次/);
  assert.equal(rows()[2].children[2].textContent, '0 次');
});

test('缺组件、缺汇总或矛盾时不给出部分合计，不影响原有跨页趋势和峰值', () => {
  const current = require('./stats.js');
  for (const edit of [null, s => { delete s.openingExcess; }, s => { s.openingExcess[5] = 0; },
    s => { s.minutes[1].duplicates--; s.minutes[1].conflicts++; }]) {
    const stats = {
      ...current,
      summarize(spans, events) {
        const result = current.summarize(spans, events);
        if (edit) edit(result.sessions[0]);
        return result;
      }
    };
    const get = load(undefined, stats, edit ? undefined : 'opening-audit.js');
    assert.match(get('opening-summary').textContent, /38 次 \/ 15 分钟.*暂无法合计/);
    assert.match(get('opening-rows').children[0].textContent, /原因待核对/);
    get('opening-fixed').click();
    assert.match(get('opening-summary').textContent, /38 次 \/ 10 分钟.*暂无法合计/);
    assert.doesNotMatch(get('opening-summary').textContent, /重复|冲突|多计|次数不变/);
    get('opening-rows').children[1].children[0].children[0].click();
    assert.equal(get('panel').focused, true);
    assert.equal(get('window-count').textContent, '17 次');
    get('jump').click();
    assert.match(get('range').textContent, /第 13–24 段/);
  }
  const get = load(undefined, {
    ...current,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      delete result.sessions[2].openingExcess;
      return result;
    }
  });
  assert.match(get('opening-summary').textContent, /暂无法合计/);
  get('opening-fixed').click();
  assert.match(get('opening-summary').textContent, /重复 18 行.*冲突 1 行.*会多计 1 次/);
  get('opening-fixed').click();
  assert.match(get('opening-summary').textContent, /暂无法合计/);
});

test('只有按档对比时仍有核对，保持原生行列标题、可读状态和非颜色提示', () => {
  const get = load(undefined, undefined, 'fixed-opening.js');
  const summary = get('opening-summary');
  assert.match(summary.textContent, /57 行校正为 38 次.*重复 18 行.*冲突 1 行.*会多计 1 次/);
  assert.match(get('opening-caption').textContent, /先按整场校正，再统计本档/);
  assert.match(html, /<th scope="col">校正前与排除<\/th>\s*<th scope="col">开场计入<\/th>/);
  assert.match(html, /id="opening-summary" role="status" aria-atomic="true"/);
  assert.match(css, /#opening-rows \.opening-impact[^}]*font-weight: 700/);
  const note = get('opening-rows').children[0].children[2].children[1];
  assert.equal(note.className, 'opening-impact');
  assert.equal(note.textContent, '会多计 1 次');
  assert.equal(note.attrs['aria-hidden'], undefined);
  get('opening-choices').children[0].click();
  assert.match(summary.textContent, /重复 0 行.*冲突 0 行.*次数不变/);
  assert.doesNotMatch(get('opening-rows').textContent + summary.textContent, /会多计/);
  assert.equal(summary.children.length, 1);
});

test('切档只取缓存汇总，保持单场页码、趋势模式与峰值位置，不读取附注或显示事件号', () => {
  const current = require('./stats.js');
  let runs = 0;
  let reads = 0;
  const spans = [{ id: 1, startMs: 0, endMs: 780000 }];
  const events = [0, 0, 300000, 60000, 720000].map((atMs, i) => ({
    sessionId: 1, eventId: i < 3 ? 977321 : 977321 + i, atMs, kind: 'sc'
  }));
  const extra = { ...events[0] };
  Object.defineProperty(extra, 'note', { enumerable: true, get() { assert.fail('不读合成附注'); } });
  events.push(extra);
  const get = load({ spans, events }, {
    ...current,
    summarize(spans, events) {
      runs++;
      const result = current.summarize(spans, events);
      const s = result.sessions[0];
      const values = s.openingExcess;
      Object.defineProperty(s, 'openingExcess', { get() { reads++; return values; } });
      Object.defineProperty(s, 'events', { get() { assert.fail('不访问事件明细'); } });
      return result;
    }
  });
  get('net-only').click();
  get('jump').click();
  get('next').click();
  const chart = get('chart').children[0];
  const jump = get('jump').textContent;
  assert.match(jump, /2\/2.*第 13 段/);
  const choices = get('opening-choices').children;
  for (let i = 0; i < 24; i++) {
    if (!(i % 3)) get('opening-fixed').click();
    choices[i % 3].click();
    const summary = get('opening-summary');
    const rows = get('opening-rows');
    assert.match(summary.textContent, i % 3 === 2 ? /冲突 3 行.*次数不变/ : /冲突 2 行.*会多计 1 次/);
    assert.doesNotMatch(JSON.stringify([summary, rows]), /97732[1-5]|eventId|secondMs|atMs|附注|undefined|NaN/);
    assert.equal(get('chart').children[0], chart);
    assert.equal(get('jump').textContent, jump);
    assert.equal(get('net-only').attrs['aria-pressed'], 'true');
    assert.match(get('range').textContent, /第 13–13 段/);
  }
  assert.equal(runs, 1);
  assert.equal(reads, 1);
  get('jump').click();
  assert.equal(get('minute-rows').children[0].children[0].focused, true);
});

test('等长开场默认五分钟，完整空场纳入分母，峰值限在档内', () => {
  const get = load();
  assert.equal(get('opening-results').hidden, false);
  assert.match(get('opening-summary').textContent, /前 5 分钟.*纳入 3 \/ 3 场.*38 次 \/ 15 分钟.*2\.53 次/);
  assert.match(get('opening-caption').textContent, /前 5 分钟.*UTC\+08:00/);
  const rows = get('opening-rows').children;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0].children.slice(1, 4).map(c => c.text), ['49 行', '30 次', '6.00 次']);
  assert.deepEqual(rows[0].children[1].children.map(c => c.textContent), ['重复 18 行', '冲突 1 行']);
  assert.deepEqual(rows[0].children[2].children.map(c => c.textContent), ['若仅按本档校正', '会多计 1 次']);
  assert.match(rows[0].children[5].textContent, /10 次.*06-12 23:59:42\.001/);
  assert.match(rows[1].children[5].textContent, /3 次.*06-13 18:31:40\.001/);
  assert.equal(rows[2].children[2].textContent, '0 次');
  assert.equal(rows[2].children[5].textContent, '无峰值');
  assert.equal(get('window-count').textContent, '30 次');
});

test('对比峰值以开场为零点，保留 UTC+08:00 跨年日期和毫秒，切档清除旧起点', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 900);
  const get = load({
    spans: [{ id: 1, startMs, endMs: startMs + 300000 }],
    events: [59500, 60500].map((t, i) => ({ sessionId: 1, eventId: i + 1, atMs: startMs + t, kind: 'chat' }))
  });
  const peak = () => get('opening-rows').children[0].children[5].textContent;
  assert.match(peak(), /2 次.*开场后 0 分 0\.501 秒.*2027-01-01 00:00:00\.401/);
  get('opening-choices').children[0].click();
  assert.match(peak(), /1 次.*开场后 0 分 0 秒.*2026-12-31 23:59:59\.900/);
  assert.doesNotMatch(peak(), /2027/);
});

test('一、五、十分钟切换重新计算分母，不足观察时长的行不生成零值', () => {
  const get = load();
  const [one, five, ten] = get('opening-choices').children;
  const rows = () => get('opening-rows').children;
  const original = rows()[0];
  assert.equal(five.attrs['aria-pressed'], 'true');
  five.click();
  assert.equal(rows()[0], original);
  ten.click();
  assert.match(get('opening-summary').textContent, /前 10 分钟.*纳入 2 \/ 3 场.*117 次 \/ 20 分钟.*5\.85 次/);
  assert.deepEqual(rows()[0].children.slice(1, 4).map(c => c.text), ['105 行', '85 次', '8.50 次']);
  assert.deepEqual(rows()[0].children[1].children.map(c => c.textContent), ['重复 18 行', '冲突 2 行']);
  assert.deepEqual(rows()[0].children[2].children.map(c => c.textContent), ['若仅按本档校正', '次数不变']);
  assert.match(rows()[0].children[5].textContent, /30 次.*06-13 00:03:30/);
  assert.equal(rows()[2].children.length, 2);
  assert.equal(rows()[2].children[1].attrs.colspan, '5');
  assert.match(rows()[2].children[1].textContent, /观察 6 分 0 秒.*不足 10 分钟.*未纳入/);
  one.click();
  assert.match(get('opening-summary').textContent, /前 1 分钟.*纳入 3 \/ 3 场.*5 次 \/ 3 分钟.*1\.67 次/);
  assert.equal(ten.attrs['aria-pressed'], 'false');
  assert.equal(one.attrs['aria-pressed'], 'true');
  assert.equal(rows()[2].children.length, 6);
  assert.equal(rows()[0].children[2].textContent, '3 次');
  assert.match(get('overview-title').textContent, /3 场合计 · 227 次互动.*5\.47 次/);
});

test('无完整场、仅一场及全冲突场，分母按毫秒判定并清除上档状态', () => {
  const get = load({
    spans: [299999, 300000].map((endMs, i) => ({ id: i + 1, startMs: 0, endMs })),
    events: [1, 2, 2].map((sessionId, i) => ({ sessionId, eventId: 1, atMs: i, kind: 'chat' }))
  });
  const summary = () => get('opening-summary').textContent;
  const rows = () => get('opening-rows').children;
  const [one, , ten] = get('opening-choices').children;
  assert.match(summary(), /纳入 1 \/ 2 场.*0 次 \/ 5 分钟.*0\.00 次.*无法跨场比较/);
  assert.match(rows()[0].textContent, /4 分 59\.999 秒/);
  assert.equal(rows()[1].children[1].text, '2 行');
  assert.match(rows()[1].children[1].textContent, /重复 0 行.*冲突 2 行/);
  assert.equal(rows()[1].children[5].textContent, '无峰值');
  one.click();
  assert.match(summary(), /纳入 2 \/ 2 场.*1 次 \/ 2 分钟.*0\.50 次/);
  ten.click();
  assert.match(summary(), /纳入 0 \/ 2 场.*无法计算平均值/);
  assert.doesNotMatch(summary(), /NaN|Infinity|0\.00|0\.50/);
  assert.ok(rows().every(tr => tr.children.length === 2));
  assert.equal(get('opening-rows').textContent.includes('峰值'), false);
});

test('对比表可跳至全场并聚焦，切档保留单场页码，原连续峰值仍可跨页', () => {
  const get = load();
  const [one, , ten] = get('opening-choices').children;
  const visit = i => get('opening-rows').children[i].children[0].children[0].click();
  ten.click();
  visit(1);
  assert.equal(get('panel').focused, true);
  assert.equal(get('choices').children[1].attrs['aria-pressed'], 'true');
  assert.match(get('session-title').textContent, /场次 02/);
  assert.equal(get('count').textContent, '131 次');
  assert.equal(get('window-count').textContent, '17 次');
  get('window-parts').children[1].click();
  const last = get('minute-rows').children[0];
  assert.match(last.textContent, /第 13 段/);
  one.click();
  assert.equal(get('minute-rows').children[0], last);
  assert.equal(get('opening-return').hidden, false);
  visit(1);
  assert.match(get('range').textContent, /第 1–12 段/);
  ten.click();
  visit(2);
  assert.equal(get('count').textContent, '0 次');
  assert.equal(get('window-parts').hidden, true);
  assert.equal(ten.attrs['aria-pressed'], 'true');
  assert.match(get('opening-summary').textContent, /117 次 \/ 20 分钟/);
});

test('开场趋势同档共用刻度，逐分钟文本等价，反复切档未叠加控件', () => {
  const get = load();
  const buttons = get('opening-choices').children;
  const trends = () => get('opening-rows').children.map(tr => tr.children[4]?.children[0]);
  const height = mark => Number(mark.children[0].children[0].attrs.height);
  const [first, second, zero] = trends();
  assert.deepEqual(first.children.map(height), [7.2, 14.4, 9.6, 16.8, 24]);
  assert.equal(height(first.children[0]), height(second.children[2]));
  assert.ok(zero.children.every(mark => height(mark) === 0));
  assert.equal(first.attrs.role, 'img');
  assert.equal(first.attrs['aria-label'], '第 1 分钟 3 次，第 2 分钟 6 次，第 3 分钟 4 次，第 4 分钟 7 次，第 5 分钟 10 次');
  for (let i = 0; i < 90; i++) {
    buttons[i % 3].click();
    assert.equal(get('opening-choices').children, buttons);
    assert.equal(get('opening-rows').children.length, 3);
    assert.equal(buttons.filter(b => b.attrs['aria-pressed'] === 'true').length, 1);
    const n = [1, 5, 10][i % 3];
    for (const series of trends().filter(Boolean)) {
      assert.equal(series.children.length, n);
      assert.ok(series.children.every(mark => height(mark) >= 0 && height(mark) <= 24));
    }
  }
});

test('开场表键盘入口、读屏标签、状态、行头与高对比样式均可定位', () => {
  const get = load();
  assert.match(html, /id="opening-panel" tabindex="-1" aria-labelledby="opening-title"/);
  assert.match(html, /id="opening-summary" role="status" aria-atomic="true"/);
  assert.match(html, /id="opening-results" role="region" aria-label="[^"]+" tabindex="0"/);
  assert.match(html, /id="opening-return" href="#opening-panel"/);
  assert.match(css, /#opening-results\s*\{\s*overflow-x: auto/);
  assert.match(css, /forced-colors: active[\s\S]*#opening-choices[\s\S]*\.opening-trend svg \{ fill: CanvasText/);
  const controls = get('opening-choices').children;
  assert.equal(controls.length, 3);
  assert.ok(controls.every(b => b.tag === 'button' && b.type === 'button' && b.attrs['aria-controls'] === 'opening-results'));
  for (const tr of get('opening-rows').children) {
    const th = tr.children[0];
    assert.equal(th.attrs.scope, 'row');
    const button = th.children[0];
    assert.equal(button.tag, 'button');
    assert.equal(button.type, 'button');
    assert.equal(button.attrs['aria-controls'], 'panel');
    assert.ok(button.attrs['aria-label'].includes(button.textContent));
  }
});

test('32 场对比最多绘制 320 个分钟值，汇总舍入到分位且页面不带事件标识', () => {
  const spans = Array.from({ length: 32 }, (_, i) => ({ id: i + 1, startMs: 0, endMs: 600000 }));
  const events = Array.from({ length: 328 }, (_, i) =>
    ({ sessionId: 1 + i % 32, eventId: 950000 + i, atMs: i * 1700, kind: 'chat' }));
  events.push({ ...events[0], extra: '不显示的合成备注' });
  const get = load({ spans, events });
  get('opening-choices').children[2].click();
  assert.match(get('opening-summary').textContent, /纳入 32 \/ 32 场.*328 次 \/ 320 分钟.*1\.03 次/);
  const rows = get('opening-rows').children;
  assert.equal(rows.length, 32);
  assert.equal(rows.flatMap(tr => tr.children[4].children[0].children).length, 320);
  assert.doesNotMatch(JSON.stringify(rows), /eventId|atMs|950000|不显示的合成备注/);
  rows[31].children[0].children[0].click();
  assert.match(get('session-title').textContent, /场次 32/);
  assert.equal(get('count').textContent, '10 次');
});

test('缺少开场脚本或混用旧统计时明确提示，保留全场峰值与定位', () => {
  const current = require('./stats.js');
  const partial = edit => ({
    OPENING_MINUTES: current.OPENING_MINUTES,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      edit(result.sessions[1].openings);
      return result;
    }
  });
  const versions = [
    { summarize: current.summarize },
    partial(a => { delete a[10]; }),
    partial(a => { a[10] = null; }),
    partial(a => { delete a[5].durationMs; }),
    partial(a => { delete a[1].windowPeak; })
  ];
  for (const get of [load(undefined, undefined, 'opening-panel.js'), ...versions.map(version => load(undefined, version))]) {
    assert.equal(get('review').hidden, false);
    assert.equal(get('opening-choices').hidden, true);
    assert.equal(get('opening-results').hidden, true);
    assert.equal(get('opening-return').hidden, true);
    assert.match(get('opening-summary').textContent, /同一版本/);
    assert.equal(get('window-count').textContent, '30 次');
    get('choices').children[1].click();
    get('jump').click();
    assert.match(get('range').textContent, /第 13–24 段/);
  }
});

test('校正前峰值归因与分钟行头对应，按原因循环定位且不重绘同页', () => {
  const get = load();
  assert.match(get('correction-summary').textContent, /校正前峰值第 2 段.*24 行.*6 次.*重复 18 行.*冲突 0 行/);
  const [repeat, conflict] = get('correction-actions').children;
  assert.match(repeat.textContent, /重复 18 行.*1 段.*查看第 2 段/);
  assert.match(conflict.textContent, /冲突 2 行.*2 段.*查看第 5 段/);
  const rows = get('minute-rows').children;
  for (const [button, n, text] of [[conflict, 5, '冲突 1 行'], [repeat, 2, '重复 18 行'],
    [conflict, 8, '冲突 1 行'], [conflict, 5, '冲突 1 行']]) {
    get('minute-details').open = false;
    button.click();
    assert.equal(get('minute-details').open, true);
    assert.equal(get('minute-rows').children, rows);
    const heading = rows[n - 1].children[0];
    assert.equal(heading.tabIndex, -1);
    assert.equal(heading.focused, true);
    assert.ok(heading.textContent.includes(text));
    assert.ok(get('feedback').textContent.includes('第 ' + n + ' 段'));
    assert.ok(get('feedback').textContent.includes(text));
  }
  assert.match(rows[7].children[0].textContent, /窗内 12 次/);
  assert.match(conflict.textContent, /查看第 8 段/);
  assert.equal(get('correction-return').hidden, false);
  assert.equal(get('window-count').textContent, '30 次');
});

test('同一分钟两类排除，跨页到一毫秒尾段，再由连续峰值返回，两个定位顺序独立', () => {
  const startMs = Date.UTC(2026, 5, 12, 15, 48);
  const e = (eventId, d) => ({ sessionId: 1, eventId, atMs: startMs + d, kind: 'chat' });
  const get = load({
    spans: [{ id: 1, startMs, endMs: startMs + 720001 }],
    events: [e(1, 0), e(1, 0), e(2, 0), e(2, 720000), e(3, 720000), e(3, 720000)]
  });
  const [repeat, conflict] = get('correction-actions').children;
  assert.match(get('correction-summary').textContent, /第 1 段.*2 段并列.*重复 1 行，冲突 1 行/);
  conflict.click();
  assert.match(repeat.textContent, /查看第 1 段/);
  assert.match(conflict.textContent, /查看第 13 段/);
  get('minute-details').open = false;
  conflict.click();
  assert.equal(get('minute-details').open, true);
  assert.equal(get('minute-rows').children.length, 1);
  const last = get('minute-rows').children[0].children;
  assert.equal(last[0].focused, true);
  assert.match(last[0].textContent, /第 13 段.*06-13 00:00:00 – 00:00:00\.001.*重复 1 行，冲突 1 行/);
  assert.deepEqual(last.slice(1).map(c => c.textContent), ['3', '1', '2']);
  assert.match(get('feedback').textContent, /场次 01.*第 13 段.*重复 1 行，冲突 1 行/);
  assert.equal(get('next').attrs['aria-disabled'], 'true');
  get('window-parts').children[0].click();
  assert.match(get('minute-rows').children[0].textContent, /第 1 段.*窗内 1 次.*重复 1 行/);
  repeat.click();
  repeat.click();
  assert.match(get('range').textContent, /第 13–13 段/);
  assert.match(conflict.textContent, /查看第 1 段/);
});

test('空场、未排除、全冲突与只含重放的场次切换后不留旧原因或按钮', () => {
  const get = load({
    spans: [1, 2, 3, 4].map(id => ({ id, startMs: 0, endMs: 60000 })),
    events: [1, 1, 2, 2, 3].map((sessionId, i) => ({ sessionId, eventId: 1, atMs: i === 1 ? 1 : 0, kind: 'gift' }))
  });
  const actions = get('correction-actions');
  const choices = get('choices').children;
  for (let i = 0; i < 32; i++) {
    const n = i % 4;
    choices[n].click();
    assert.equal(actions.children.length, n < 2 ? 1 : 0);
    assert.equal(actions.hidden, n >= 2);
    assert.equal(get('correction-return').hidden, n >= 2);
    if (!n) {
      assert.match(actions.textContent, /冲突 2 行/);
      assert.equal(get('window-count').textContent, '无峰值');
      assert.match(get('correction-summary').textContent, /2 行校正为 0 次/);
    } else if (n === 1) {
      assert.match(actions.textContent, /重复 1 行/);
      assert.equal(get('window-count').textContent, '1 次');
    } else {
      assert.match(get('correction-summary').textContent, /没有因重复或冲突排除/);
      assert.doesNotMatch(get('minute-rows').textContent, /重复|冲突/);
      assert.doesNotMatch(get('feedback').textContent, /重复|冲突/);
    }
    if (n < 2) actions.children[0].click();
  }
});

test('缺少组件、旧版无分项、负数、分段或整场不守恒时降级，不把缺失当作零', () => {
  const current = require('./stats.js');
  const alternate = edit => ({
    ...current,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      edit(result.sessions[0].minutes);
      return result;
    }
  });
  const versions = [
    alternate(minutes => minutes.forEach(b => { delete b.duplicates; delete b.conflicts; })),
    alternate(minutes => { minutes[1].duplicates = -1; minutes[1].conflicts = 19; }),
    alternate(minutes => { minutes[1].duplicates = 17; }),
    alternate(minutes => { minutes[1].duplicates = 17; minutes[1].conflicts = 1; })
  ];
  assert.match(html, /id="correction-summary">分段原因暂不可用/);
  for (const stats of [null, ...versions]) {
    const get = load(undefined, stats, stats ? undefined : 'correction-panel.js');
    assert.equal(get('review').hidden, false);
    assert.equal(get('correction-actions').hidden, true);
    assert.equal(get('correction-return').hidden, true);
    if (stats) assert.match(get('correction-summary').textContent, /核对离线文件版本/);
    assert.doesNotMatch(get('minute-rows').textContent, /重复|冲突/);
    assert.equal(get('minute-rows').children[1].children[3].textContent, '18');
    assert.equal(get('window-count').textContent, '30 次');
    assert.match(get('opening-summary').textContent, /38 次 \/ 15 分钟/);
    get('choices').children[1].click();
    get('window-parts').children[1].click();
    assert.match(get('range').textContent, /第 13–24 段/);
  }
});

test('48 小时密集排除只建两个定位按钮，分钟表按页绘制且不含事件编号', () => {
  const spans = [{ id: 1, startMs: 0, endMs: 2880 * 60000 }];
  const events = [];
  for (let i = 0; i < 2880; i++) {
    const e = { sessionId: 1, eventId: i + 1, atMs: i * 60000, kind: 'chat' };
    events.push(e, { ...e }, { ...e, eventId: 948012 });
  }
  const get = load({ spans, events });
  const actions = get('correction-actions');
  assert.equal(actions.children.length, 2);
  assert.match(actions.textContent, /重复 2880 行.*涉及 2880 段.*冲突 2880 行.*涉及 2880 段/);
  for (let i = 0; i < 13; i++) actions.children[1].click();
  assert.match(get('range').textContent, /第 13–24 段/);
  assert.equal(get('minute-rows').children.length, 12);
  assert.doesNotMatch(JSON.stringify([actions, get('minute-rows'), get('correction-summary')]), /eventId|atMs|948012/);
});

test('定位使用原生按钮、可聚焦行头与返回链接，状态和原因文字不依赖颜色', () => {
  const get = load();
  assert.match(html, /id="correction-panel" tabindex="-1" aria-labelledby="correction-title"/);
  assert.match(html, /id="correction-return" href="#correction-panel"/);
  assert.match(html, /id="correction-actions" role="group" aria-label="[^"]+"/);
  assert.match(css, /#correction-actions:not\(\[hidden\]\).*flex-wrap: wrap/);
  assert.match(css, /forced-colors: active[\s\S]*tbody th\[tabindex\]:focus/);
  for (const button of get('correction-actions').children) {
    assert.equal(button.tag, 'button');
    assert.equal(button.type, 'button');
    assert.equal(button.attrs['aria-controls'], 'minute-details');
    assert.match(button.textContent, /查看第 \d+ 段/);
  }
  const [a, b] = get('correction-actions').children;
  b.click();
  get('opening-rows').children[1].children[0].children[0].click();
  assert.equal(get('correction-actions').hidden, true);
  get('choices').children[0].click();
  assert.notEqual(a, get('correction-actions').children[0]);
  assert.match(get('correction-actions').children[1].textContent, /查看第 5 段/);
});

test('固定两场后同时给出三档分母和均值，取消固定保留原档位', () => {
  const get = load();
  const toggle = get('opening-fixed');
  const buttons = get('opening-choices').children;
  const summary = () => get('opening-summary').textContent;
  const rows = () => get('opening-rows').children;
  assert.equal(toggle.hidden, false);
  assert.equal(toggle.attrs['aria-pressed'], 'false');
  assert.match(summary(), /38 次 \/ 15 分钟/);
  toggle.click();
  assert.equal(toggle.attrs['aria-pressed'], 'true');
  assert.match(summary(), /固定.*前 5 分钟.*纳入 2 \/ 3 场.*57 行校正为 38 次 \/ 10 分钟.*3\.80 次/);
  assert.match(buttons[0].textContent, /1 分钟.*2\.50 次.*5 次 \/ 2 分钟/);
  assert.match(buttons[1].textContent, /5 分钟.*3\.80 次.*38 次 \/ 10 分钟/);
  assert.match(buttons[2].textContent, /10 分钟.*5\.85 次.*117 次 \/ 20 分钟/);
  assert.match(rows()[0].children[5].textContent, /10 次.*06-12 23:59:42\.001/);
  assert.equal(rows()[2].children.length, 2);
  assert.match(rows()[2].textContent, /观察 6 分 0 秒.*10 分钟.*未纳入/);
  buttons[0].click();
  assert.match(summary(), /固定.*前 1 分钟.*纳入 2 \/ 3 场.*5 次 \/ 2 分钟/);
  assert.equal(rows()[2].children.length, 2);
  toggle.click();
  assert.equal(buttons[0].attrs['aria-pressed'], 'true');
  assert.match(summary(), /前 1 分钟.*纳入 3 \/ 3 场.*5 次 \/ 3 分钟/);
  assert.doesNotMatch(summary(), /固定/);
  assert.equal(rows()[2].children[2].textContent, '0 次');
  assert.deepEqual(buttons.map(b => b.textContent), ['1 分钟', '5 分钟', '10 分钟']);
});

test('短空场退出造成的表面增长，固定场次后页面显示同组均值下降', () => {
  const spans = [10, 10, 5].map((n, i) => ({ id: i + 1, startMs: 0, endMs: n * 60000 }));
  const events = [];
  for (const sessionId of [1, 2]) {
    for (let i = 0; i < 35; i++) {
      const m = i < 20 ? Math.floor(i / 4) : 5 + Math.floor((i - 20) / 3);
      events.push({ sessionId, eventId: i + 1, atMs: m * 60000, kind: 'chat' });
    }
  }
  const get = load({ spans, events });
  const [, five, ten] = get('opening-choices').children;
  const summary = () => get('opening-summary').textContent;
  assert.match(summary(), /40 次 \/ 15 分钟.*2\.67 次/);
  ten.click();
  assert.match(summary(), /70 次 \/ 20 分钟.*3\.50 次/);
  get('opening-fixed').click();
  assert.match(summary(), /固定.*70 次 \/ 20 分钟.*3\.50 次/);
  five.click();
  assert.match(summary(), /固定.*40 次 \/ 10 分钟.*4\.00 次/);
  assert.equal(get('opening-rows').children[2].children.length, 2);
  assert.equal(get('count').textContent, '35 次');
});

test('缺少固定组件时保留按档比较，档位或汇总不一致时只停用开场区', () => {
  const fallback = load(undefined, undefined, 'fixed-opening.js');
  assert.equal(fallback('opening-fixed').hidden, true);
  assert.match(fallback('opening-scope').textContent, /固定场次暂不可用/);
  assert.match(fallback('opening-summary').textContent, /38 次 \/ 15 分钟/);
  fallback('opening-choices').children[2].click();
  assert.match(fallback('opening-summary').textContent, /117 次 \/ 20 分钟/);
  const current = require('./stats.js');
  const versions = [[1, 5], [5, 10], [1, 10, 5], [1, 5, 5, 10]].map(OPENING_MINUTES => ({ ...current, OPENING_MINUTES }));
  versions.push({
    ...current,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      result.sessions[0].openings[5].count++;
      return result;
    }
  });
  for (const stats of versions) {
    const get = load(undefined, stats);
    assert.equal(get('review').hidden, false);
    assert.equal(get('opening-fixed').hidden, true);
    assert.equal(get('opening-choices').hidden, true);
    assert.equal(get('opening-results').hidden, true);
    assert.match(get('opening-summary').textContent, /同一版本/);
    assert.equal(get('window-count').textContent, '30 次');
    get('correction-actions').children[0].click();
    assert.match(get('feedback').textContent, /第 2 段.*重复 18 行/);
  }
});

test('无共同场次不算均值，差一毫秒不补齐，切回时恢复短场的开场峰值', () => {
  const get = load({
    spans: [{ id: 1, startMs: 1, endMs: 600000 }],
    events: [{ sessionId: 1, eventId: 1, atMs: 2, kind: 'chat' }]
  });
  const toggle = get('opening-fixed');
  const choices = get('opening-choices');
  const rows = get('opening-rows');
  assert.match(rows.textContent, /1 次 · 开场后/);
  toggle.click();
  for (const button of choices.children) {
    button.click();
    const summary = get('opening-summary').textContent;
    assert.match(summary, /纳入 0 \/ 1 场.*无法计算平均值/);
    assert.match(get('opening-scope').textContent, /没有观察满 10 分钟.*取消固定/);
    assert.match(rows.textContent, /9 分 59\.999 秒.*固定场次要求满 10 分钟.*未纳入/);
    // 表头的 00.001 是开场秒数。无分母时，汇总、档位和数据单元格不能给出均值。
    const [heading, ...cells] = rows.children[0].children;
    assert.match(heading.textContent, /1970-01-01 08:00:00\.001/);
    assert.doesNotMatch(summary + choices.textContent + cells.map(c => c.textContent).join(''), /NaN|Infinity|0\.00|次 \/|开场后/);
  }
  choices.children[0].click();
  toggle.click();
  assert.match(rows.textContent, /1 次 · 开场后/);
  assert.match(get('opening-summary').textContent, /1 次 \/ 1 分钟.*1\.00 次/);
});

test('固定后仅一场完整，全冲突和空场均保留零值与真实分母', () => {
  for (const ids of [[], [1, 1]]) {
    const get = load({
      spans: [600000, 300000].map((endMs, i) => ({ id: i + 1, startMs: 0, endMs })),
      events: ids.map((eventId, atMs) => ({ sessionId: 1, eventId, atMs, kind: 'sc' }))
    });
    get('opening-fixed').click();
    assert.match(get('opening-summary').textContent, /纳入 1 \/ 2 场.*0 次 \/ 5 分钟.*0\.00 次.*无法跨场比较/);
    const cells = get('opening-rows').children[0].children;
    assert.equal(cells[1].text, ids.length + ' 行');
    assert.equal(cells[1].textContent.includes('冲突 2 行'), !!ids.length);
    assert.equal(cells[5].textContent, '无峰值');
    assert.ok(cells[4].children[0].children.every(mark => mark.children[0].children[0].attrs.height === '0'));
    assert.ok(get('opening-choices').children.every(b => b.textContent.includes('每分钟 0.00 次')));
  }
});

test('固定模式共用刻度，排除高频短场，跨年峰值和逐分钟文字保持准确', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 59, 59, 900);
  const spans = [600000, 599999].map((d, i) => ({ id: i + 1, startMs, endMs: startMs + d }));
  const events = [59500, 60500, 590000, 590000, 590000, 590000]
    .map((t, i) => ({ sessionId: 1, eventId: i + 1, atMs: startMs + t, kind: 'gift' }));
  for (let i = 1; i <= 12; i++) events.push({ sessionId: 2, eventId: i, atMs: startMs, kind: 'chat' });
  const get = load({ spans, events });
  const cells = () => get('opening-rows').children[0].children;
  const trend = () => cells()[4].children[0];
  const height = i => Number(trend().children[i].children[0].children[0].attrs.height);
  assert.equal(height(0), 2);
  get('opening-fixed').click();
  assert.equal(height(0), 6);
  assert.match(cells()[5].textContent, /2 次.*开场后 0 分 0\.501 秒.*2027-01-01 00:00:00\.401/);
  assert.match(get('opening-caption').textContent, /固定.*UTC\+08:00.*三档共用刻度/);
  const [one, , ten] = get('opening-choices').children;
  ten.click();
  assert.equal(height(0), 6);
  assert.equal(height(9), 24);
  assert.match(trend().attrs['aria-label'], /第 1 分钟 1 次.*第 10 分钟 4 次/);
  assert.match(cells()[5].textContent, /4 次/);
  one.click();
  assert.equal(height(0), 6);
  assert.equal(trend().attrs['aria-label'], '第 1 分钟 1 次');
  assert.match(cells()[5].textContent, /1 次.*2026-12-31 23:59:59\.900/);
  assert.doesNotMatch(cells()[5].textContent, /2027/);
  get('opening-fixed').click();
  assert.equal(height(0), 2);
});

test('反复固定与取消保持焦点入口和全场跨页位置，未入选场次仍能查看', () => {
  const get = load();
  const toggle = get('opening-fixed');
  const choices = get('opening-choices');
  const buttons = choices.children;
  const visit = i => get('opening-rows').children[i].children[0].children[0].click();
  visit(1);
  get('window-parts').children[1].click();
  const last = get('minute-rows').children[0];
  assert.match(last.textContent, /第 13 段/);
  assert.equal(last.children[0].focused, true);
  for (let i = 0; i < 60; i++) {
    const locked = i % 2 === 0;
    toggle.click();
    buttons[i % 3].click();
    assert.equal(get('opening-fixed'), toggle);
    assert.equal(toggle.attrs['aria-pressed'], String(locked));
    assert.equal(choices.children, buttons);
    assert.equal(buttons.filter(b => b.attrs['aria-pressed'] === 'true').length, 1);
    assert.ok(buttons.every(b => b.children.length === (locked ? 2 : 0)));
    assert.equal(get('opening-rows').children.length, 3);
    assert.equal(get('minute-rows').children[0], last);
    assert.equal(get('count').textContent, '131 次');
    assert.match(get('overview-title').textContent, /227 次互动.*5\.47 次/);
  }
  toggle.click();
  buttons[0].click();
  assert.equal(get('opening-rows').children[2].children.length, 2);
  get('panel').focused = false;
  visit(2);
  assert.equal(get('panel').focused, true);
  assert.equal(get('count').textContent, '0 次');
  assert.equal(get('opening-return').hidden, false);
  visit(0);
  get('correction-actions').children[1].click();
  assert.match(get('feedback').textContent, /第 5 段.*冲突 1 行/);
  assert.match(get('opening-summary').textContent, /固定.*前 1 分钟.*纳入 2 \/ 3 场/);
});

test('固定模式用原生切换按钮、可读状态、文字分母和高对比选中标记', () => {
  const get = load();
  const toggle = get('opening-fixed');
  assert.equal(toggle.tag, 'button');
  assert.match(html, /id="opening-fixed" type="button" aria-pressed="false" aria-controls="opening-choices opening-summary opening-results opening-halves" aria-describedby="opening-scope" hidden/);
  assert.match(html, /id="opening-summary" role="status" aria-atomic="true"/);
  assert.match(css, /#opening-fixed\[aria-pressed="true"\]::before.*content: "✓ /);
  assert.match(css, /forced-colors: active[\s\S]*#opening-fixed\[aria-pressed="true"\].*double Highlight/);
  assert.match(css, /#opening-choices:not\(\[hidden\]\).*flex-wrap: wrap/);
  assert.equal(get('opening-scope').hidden, false);
  const name = toggle.textContent;
  assert.match(name, /固定满 10 分钟的场次/);
  assert.match(get('opening-scope').textContent, /默认.*固定后.*2 场/);
  toggle.click();
  assert.equal(name, toggle.textContent);
  assert.match(get('opening-scope').textContent, /累计.*不能相加.*仅代表入选场次.*取消固定/);
  assert.equal(get('opening-choices').children[1].textContent, '5 分钟 每分钟 3.80 次 38 次 / 10 分钟');
  assert.equal(get('opening-rows').children[2].children[0].attrs.scope, 'row');
});

test('固定模式最多绘制 320 个分钟值，半分位进位，无事件编号或附加字段', () => {
  const spans = Array.from({ length: 32 }, (_, i) => ({ id: i + 1, startMs: 0, endMs: 600000 }));
  const events = Array.from({ length: 328 }, (_, i) =>
    ({ sessionId: 1 + i % 32, eventId: 951000 + i, atMs: i * 1700, kind: 'gift' }));
  events.push({ ...events[0], extra: '合成附加内容' });
  const get = load({ spans, events });
  get('opening-fixed').click();
  const ten = get('opening-choices').children[2];
  assert.equal(ten.textContent, '10 分钟 每分钟 1.03 次 328 次 / 320 分钟');
  ten.click();
  assert.match(get('opening-summary').textContent, /纳入 32 \/ 32 场.*328 行校正为 328 次 \/ 320 分钟.*1\.03 次/);
  const rows = get('opening-rows').children;
  assert.equal(rows.length, 32);
  assert.equal(rows.flatMap(tr => tr.children[4].children[0].children).length, 320);
  const result = ['fixed', 'scope', 'choices', 'summary', 'caption', 'rows'].map(key => get('opening-' + key));
  assert.doesNotMatch(JSON.stringify(result), /eventId|atMs|951000|合成附加内容/);
});

test('连续峰值窗与整段分开核对，内置第八段冲突在窗外', () => {
  const get = load();
  const note = get('window-audit');
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /窗内校正前 30 行.*重复 0 行.*冲突 0 行.*计入 30 次.*窗外.*1 行/);
  assert.match(get('feedback').textContent, /连续 60 秒峰值 30 次.*窗内校正前 30 行/);
  const heading = get('minute-rows').children[7].children[0];
  assert.match(heading.textContent, /窗内 12 次.*窗内.*冲突 0 行.*整段.*冲突 1 行/);
  get('window-parts').children[0].click();
  assert.equal(heading.focused, true);
  assert.match(get('feedback').textContent, /第 8 段.*窗内.*冲突 0 行/);
  get('correction-actions').children[1].click();
  get('correction-actions').children[1].click();
  assert.match(get('feedback').textContent, /第 8 段.*整段.*冲突 1 行/);
  get('choices').children[1].click();
  assert.match(note.textContent, /窗内校正前 17 行.*计入 17 次/);
  assert.doesNotMatch(note.textContent, /窗外/);
  get('choices').children[2].click();
  assert.equal(note.hidden, true);
  assert.equal(note.textContent, '');
});

test('相同峰值次数与整段数字下，页面正确区分四种窗内校正', () => {
  const spans = [1, 2, 3, 4].map(id => ({ id, startMs: 0, endMs: 120000 }));
  const events = [];
  for (const { id: sessionId } of spans) {
    const row = (eventId, atMs) => ({ sessionId, eventId, atMs, kind: 'chat' });
    events.push(...[0, 30000, 31000, 89999, 89999].map((t, i) => row(i + 1, t)));
    events.push(sessionId % 2 ? row(1, 0) : row(2, 30000), row(6, sessionId > 2 ? 30000 : 29999), row(6, 90000));
  }
  const get = load({ spans, events });
  for (let i = 0; i < 32; i++) {
    const index = i % 4;
    const d = index % 2;
    const c = Math.floor(index / 2);
    get('choices').children[index].click();
    const raw = 4 + d + c;
    assert.equal(get('window-audit').textContent, '窗内校正前 ' + raw + ' 行，重复 ' + d
      + ' 行，冲突 ' + c + ' 行，计入 4 次。相交分段在窗外另排除 ' + (7 - raw) + ' 行。');
    assert.equal(get('window-parts').children.length, 2);
    assert.equal(get('window-count').textContent, '4 次');
    assert.equal(get('count').textContent, '5 次');
    assert.equal(get('minute-rows').children[0].children[3].textContent, '2');
  }
});

test('跨页到午夜一毫秒尾段，只有冲突的前段可从收起状态定位并返回', () => {
  const startMs = Date.UTC(2026, 5, 12, 15, 48);
  const row = (eventId, offset) => ({ sessionId: 1, eventId, atMs: startMs + offset, kind: 'sc' });
  const get = load({
    spans: [{ id: 1, startMs, endMs: startMs + 720001 }],
    events: [row(1, 720000), row(1, 720000), row(2, 660000), row(2, 660001), row(2, 720000)]
  });
  assert.match(get('window-period').textContent, /23:59:00\.001 – 2026-06-13 00:00:00\.001.*UTC\+08:00/);
  assert.match(get('window-audit').textContent, /校正前 4 行.*重复 1 行.*冲突 2 行.*计入 1 次.*窗外另排除 1 行/);
  const [left, right] = get('window-parts').children;
  assert.equal(left.textContent, '查看第 12 段 · 窗内仅排除 1 行');
  assert.equal(right.textContent, '查看第 13 段 · 窗内 1 次');
  for (const button of [right, left, right]) {
    assert.equal(button.tag, 'button');
    assert.equal(button.type, 'button');
    assert.equal(button.attrs['aria-controls'], 'minute-details');
    get('minute-details').open = false;
    button.click();
    assert.equal(get('minute-details').open, true);
    const th = get('minute-rows').children[button === left ? 11 : 0].children[0];
    assert.equal(th.tabIndex, -1);
    assert.equal(th.focused, true);
    if (button === left) {
      assert.match(th.textContent, /第 12 段.*窗内 0 次.*窗内校正前 1 行.*冲突 1 行.*整段.*冲突 2 行/);
      assert.match(get('feedback').textContent, /第 12 段.*窗内校正前 1 行.*冲突 1 行/);
    } else {
      assert.match(th.textContent, /第 13 段.*窗内 1 次.*窗内校正前 3 行.*重复 1 行.*冲突 1 行/);
    }
  }
  get('opening-fixed').click();
  assert.match(get('range').textContent, /第 13–13 段/);
  assert.equal(get('window-return').hidden, false);
  assert.equal(get('window-parts').children[0], left);
});

test('空场、短场、全冲突和只有一个非空交集时无旧说明或空白定位', () => {
  const spans = [120000, 59999, 60000, 90000].map((endMs, i) => ({ id: i + 1, startMs: 0, endMs }));
  const row = (sessionId, atMs) => ({ sessionId, eventId: 1, atMs, kind: 'gift' });
  const get = load({ spans, events: [row(2, 1), row(3, 1), row(3, 2), row(4, 89999), row(4, 89999)] });
  const note = get('window-audit');
  for (const button of get('choices').children.slice(0, 3)) {
    get('choices').children[3].click();
    assert.equal(note.hidden, false);
    assert.match(note.textContent, /校正前 2 行.*重复 1 行.*冲突 0 行.*计入 1 次/);
    assert.equal(get('window-parts').children.length, 1);
    assert.match(get('window-parts').textContent, /第 2 段/);
    button.click();
    assert.equal(note.hidden, true);
    assert.equal(note.textContent, '');
    assert.equal(get('window-parts').children.length, 0);
    assert.doesNotMatch(get('feedback').textContent + get('minute-rows').textContent, /窗内校正前/);
  }
});

test('缺组件、旧字段或窗内分项异常时不猜测，保留原峰值、全场及跨页定位', () => {
  const current = require('./stats.js');
  const versions = [
    s => { delete s.windowAudit; },
    s => { s.windowAudit = null; },
    s => { s.windowAudit.pop(); },
    s => { s.windowAudit.reverse(); },
    s => { s.windowAudit[0].raw++; },
    s => { s.windowAudit[0].duplicates = -1; },
    s => { s.windowAudit[0].conflicts = 0.5; },
    s => { s.windowAudit[0].raw++; s.windowAudit[0].duplicates++; },
    s => { s.windowAudit[0].raw += 2; s.windowAudit[0].conflicts += 2; },
    s => { s.minutes[7].endMs--; }
  ];
  for (const change of [null, ...versions]) {
    const stats = change && {
      ...current,
      summarize(spans, events) {
        const result = current.summarize(spans, events);
        change(result.sessions[0]);
        return result;
      }
    };
    const get = load(undefined, stats, change ? undefined : 'window-audit.js');
    assert.equal(get('review').hidden, false);
    assert.match(get('window-audit').textContent, /暂不可用.*版本/);
    assert.doesNotMatch(get('minute-rows').textContent, /窗内校正前/);
    assert.equal(get('window-count').textContent, '30 次');
    assert.equal(get('window-parts').children.length, 2);
    assert.equal(get('count').textContent, '96 次');
    get('window-parts').children[0].click();
    assert.equal(get('minute-rows').children[7].children[0].focused, true);
    get('choices').children[1].click();
    get('window-parts').children[1].click();
    assert.match(get('range').textContent, /第 13–24 段/);
  }
});

test('整段完全在窗内时无法漏报排除，校正前另一个尖峰不改变选窗', () => {
  const row = (eventId, atMs) => ({ sessionId: 1, eventId, atMs, kind: 'chat' });
  const sample = {
    spans: [{ id: 1, startMs: 0, endMs: 180000 }],
    events: [row(1, 0), row(2, 0), row(2, 0), ...Array.from({ length: 32 }, () => row(3, 179999))]
  };
  const get = load(sample);
  assert.match(get('finding').textContent, /校正前峰值 08:02（32 行）.*08:00（2 次）/);
  assert.match(get('window-audit').textContent, /校正前 3 行.*重复 1 行.*计入 2 次/);
  assert.doesNotMatch(get('window-audit').textContent, /32|窗外/);
  const current = require('./stats.js');
  const partial = load(sample, {
    ...current,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      const p = result.sessions[0].windowAudit[0];
      p.raw--;
      p.duplicates--;
      return result;
    }
  });
  assert.match(partial('window-audit').textContent, /暂不可用/);
});

test('窗内文字与焦点目标可访问，密集重放不增加按钮、不展示附加字段', () => {
  const e = { sessionId: 1, eventId: 975321, atMs: 89999, kind: 'chat' };
  const events = Array.from({ length: 2048 }, () => ({ ...e }));
  events.push({ ...e, extra: '合成附注' });
  const get = load({ spans: [{ id: 1, startMs: 0, endMs: 90000 }], events });
  assert.match(html, /<p id="window-audit" hidden><\/p>/);
  assert.match(html, /id="feedback" role="status" aria-atomic="true"/);
  assert.match(css, /#window-panel > div.*overflow-wrap: anywhere/);
  assert.match(css, /forced-colors: active[\s\S]*tbody th\[tabindex\]:focus/);
  assert.equal(get('window-parts').children.length, 1);
  assert.match(get('window-audit').textContent, /2048 行.*重复 2047 行.*冲突 0 行.*计入 1 次/);
  get('window-parts').children[0].click();
  assert.match(get('feedback').textContent, /第 2 段.*窗内.*重复 2047 行/);
  assert.equal(get('minute-rows').children[1].children[0].focused, true);
  const fields = ['window-audit', 'window-parts', 'feedback', 'minute-rows'].map(get);
  assert.doesNotMatch(JSON.stringify(fields), /eventId|atMs|975321|合成附注/);
});

test('固定两场后分开核对前后五分钟，仍保留累计均值和连续峰值', () => {
  const get = load();
  const toggle = get('opening-fixed');
  const halves = get('opening-halves');
  const details = get('halves-details');
  assert.equal(halves.hidden, true);
  assert.equal(get('halves-link').hidden, true);
  toggle.click();
  assert.equal(halves.hidden, false);
  assert.equal(get('halves-link').hidden, false);
  assert.equal(details.hidden, false);
  assert.match(get('halves-summary').textContent, /固定 2 场.*合计增加 41 次.*增加 2 场.*持平 0 场.*减少 0 场/);
  const [a, b] = get('halves-values').children;
  assert.match(a.textContent, /第 1–5 分钟.*每分钟 3\.80 次.*38 次 \/ 10 分钟.*57 行.*重复 18 行.*冲突 1 行/);
  assert.match(b.textContent, /第 6–10 分钟.*每分钟 7\.90 次.*79 次 \/ 10 分钟.*80 行.*重复 0 行.*冲突 1 行/);
  const rows = get('halves-rows').children;
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /场次 01.*30 次 \/ 5 分钟.*第 5 分钟 10 次.*55 次 \/ 5 分钟.*第 9 分钟 18 次.*增加 25 次/);
  assert.match(rows[1].textContent, /场次 02.*8 次 \/ 5 分钟.*24 次 \/ 5 分钟.*增加 16 次/);
  assert.match(get('opening-choices').children[2].textContent, /每分钟 5\.85 次/);
  assert.equal(get('window-count').textContent, '30 次');
  toggle.click();
  assert.equal(halves.hidden, true);
  assert.equal(get('halves-link').hidden, true);
});

test('累计均值和次数不变时区分各场持平或互相抵消，合计增长也可有两场下降', () => {
  const spans = [1, 2, 3].map(id => ({ id, startMs: 0, endMs: 600000 }));
  for (const [last, expected] of [
    [[10, 10, 10], /合计持平.*增加 0 场，持平 3 场，减少 0 场。$/],
    [[30, 0, 0], /合计持平.*增加 1 场，持平 0 场，减少 2 场。各场增减正好抵消/],
    [[31, 0, 0], /合计增加 1 次.*增加 1 场，持平 0 场，减少 2 场。各场变化方向不同/],
    [[11, 10, 10], /合计增加 1 次.*增加 1 场，持平 2 场，减少 0 场。$/]
  ]) {
    const events = [];
    last.forEach((n, i) => {
      for (let j = 0; j < 10 + n; j++) {
        events.push({ sessionId: i + 1, eventId: j + 1, atMs: j < 10 ? 0 : 300000, kind: 'chat' });
      }
    });
    const grew = events.length === 61;
    if (grew) for (let i = 0; i < 20; i++) events.push({ ...events[0] });
    const get = load({ spans, events });
    get('opening-fixed').click();
    assert.match(get('halves-summary').textContent, expected);
    const tens = get('opening-choices').children[2].textContent;
    assert.match(tens, grew ? /2\.03 次.*61 次 \/ 30 分钟/ : /2\.00 次.*60 次 \/ 30 分钟/);
    if (grew) {
      assert.match(get('halves-values').textContent, /30 次 \/ 15 分钟.*50 行.*重复 20 行.*2\.07 次.*31 次 \/ 15 分钟/);
    }
    const lastChange = get('halves-rows').children[2].children[3].textContent;
    assert.equal(lastChange, last[2] === 0 ? '减少 10 次' : '持平');
  }
});

test('无符合条件的场次与完整零值分开表达，单场校正为零仍可核对冲突', () => {
  for (const endMs of [599999, 600000]) {
    const spans = [{ id: 1, startMs: 0, endMs }];
    const events = [0, 300000].map(atMs => ({ sessionId: 1, eventId: 1, atMs, kind: 'gift' }));
    const get = load({ spans, events });
    get('opening-fixed').click();
    const values = get('halves-values');
    const rows = get('halves-rows');
    const summary = get('halves-summary').textContent;
    if (endMs === 599999) {
      assert.match(summary, /没有观察满 10 分钟的场次.*无法比较/);
      assert.equal(get('halves-link').textContent, '查看前后五分钟对比说明');
      assert.equal(get('halves-details').hidden, true);
      assert.equal(values.children.length + rows.children.length, 0);
      assert.doesNotMatch(summary, /持平|0\.00/);
    } else {
      assert.match(summary, /固定 1 场.*合计持平.*持平 1 场/);
      assert.equal(get('halves-details').hidden, false);
      assert.equal(rows.children.length, 1);
      for (const v of values.children) assert.match(v.textContent, /0\.00 次.*0 次 \/ 5 分钟.*1 行.*冲突 1 行/);
      assert.equal(rows.textContent.match(/无峰值/g).length, 2);
    }
    assert.doesNotMatch(summary + values.textContent + rows.textContent, /NaN|Infinity|undefined|%/);
  }
});

test('零起点、并列峰、跨年与开场后的分钟序号，无百分比或外推', () => {
  const startMs = Date.UTC(2026, 11, 31, 15, 54, 59, 999);
  const spans = [{ id: 1, startMs, endMs: startMs + 600001 }];
  const events = [300000, 599999, 600000].map((t, i) => ({ sessionId: 1, eventId: i + 1, atMs: startMs + t, kind: 'sc' }));
  const get = load({ spans, events });
  get('opening-fixed').click();
  assert.match(get('halves-summary').textContent, /合计增加 2 次/);
  assert.match(get('halves-rows').textContent, /无峰值.*2 次 \/ 5 分钟.*峰值第 6 分钟 1 次（2 段并列）.*增加 2 次/);
  assert.equal(get('count').textContent, '3 次');
  assert.match(get('period').textContent, /2026-12-31 23:54:59\.999.*2027-01-01 00:05:00/);
  assert.doesNotMatch(get('halves-values').textContent + get('halves-summary').textContent, /%|Infinity/);
});

test('32 场稀疏样本均值显示相同仍有增减，精确半分位进位，未返回附加内容', () => {
  const spans = Array.from({ length: 32 }, (_, i) => ({ id: i + 1, startMs: 0, endMs: 600000 }));
  for (const [a, b, label] of [[1, 2, '增加 1 次'], [2, 1, '减少 1 次'], [4, 4, '持平']]) {
    const events = Array.from({ length: a + b }, (_, i) =>
      ({ sessionId: 1, eventId: 963001 + i, atMs: i < a ? 0 : 300000, kind: 'chat' }));
    events.push({ ...events[0], extra: '合成附注' });
    const get = load({ spans, events });
    get('opening-fixed').click();
    const values = get('halves-values');
    const summary = get('halves-summary');
    const rows = get('halves-rows');
    assert.ok(summary.textContent.includes('合计' + label));
    assert.equal(rows.children.length, 32);
    assert.equal(rows.children[0].children[3].textContent, label);
    for (const v of values.children) assert.match(v.textContent, a === 4 ? /0\.03 次.*160 分钟/ : /0\.01 次.*160 分钟/);
    assert.doesNotMatch(JSON.stringify([values, summary, rows]), /eventId|atMs|963001|合成附注/);
  }
});

test('逐场行头按原场次跳转并提供返回入口，反复换档与固定不重复挂载或影响全场页码', () => {
  const get = load();
  const toggle = get('opening-fixed');
  const back = get('opening-return');
  toggle.click();
  const details = get('halves-details');
  details.open = true;
  const rows = get('halves-rows').children;
  const button = rows[1].children[0].children[0];
  button.click();
  assert.equal(get('panel').focused, true);
  assert.equal(get('count').textContent, '131 次');
  assert.equal(back.attrs.href, '#opening-halves');
  assert.match(back.textContent, /返回前后五分钟/);
  get('window-parts').children[1].click();
  const last = get('minute-rows').children[0];
  assert.match(last.textContent, /第 13 段/);
  const buttons = get('opening-choices').children;
  for (let i = 0; i < 36; i++) {
    buttons[i % 3].click();
    assert.equal(get('halves-rows').children, rows);
    assert.equal(get('halves-values').children.length, 2);
    assert.equal(get('minute-rows').children[0], last);
    assert.equal(details.open, true);
    assert.equal(get('halves-rows').children[1].children[0].children[0], button);
    toggle.click();
    assert.equal(get('opening-halves').hidden, i % 2 === 0);
    assert.equal(get('halves-link').hidden, i % 2 === 0);
    assert.equal(back.attrs.href, '#opening-panel');
  }
  button.click();
  assert.equal(back.attrs.href, '#opening-halves');
  get('opening-rows').children[0].children[0].children[0].click();
  assert.equal(back.attrs.href, '#opening-panel');
  assert.equal(back.textContent, '返回开场对比');
  get('correction-actions').children[1].click();
  assert.match(get('feedback').textContent, /第 5 段.*冲突 1 行/);
});

test('按实际排序跳过短场，以原表下标访问入选场次', () => {
  const spans = [
    { id: 9, startMs: 100, endMs: 600100 },
    { id: 4, startMs: 20, endMs: 600019 },
    { id: 1, startMs: 100, endMs: 600100 }
  ];
  const events = [{ sessionId: 9, eventId: 1, atMs: 10_000, kind: 'gift' }];
  const get = load({ spans, events });
  get('opening-fixed').click();
  const rows = get('halves-rows').children;
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /场次 01.*持平/);
  assert.match(rows[1].textContent, /场次 09.*减少 1 次/);
  rows[1].children[0].children[0].click();
  assert.match(get('session-title').textContent, /场次 09/);
  assert.equal(get('count').textContent, '1 次');
});

test('缺组件、旧版分项缺失或前后不守恒时仅停用新增核对，累计与跨页峰值可用', () => {
  const current = require('./stats.js');
  const edited = edit => ({
    ...current,
    summarize(spans, events) {
      const result = current.summarize(spans, events);
      edit(result.sessions[0].minutes);
      return result;
    }
  });
  assert.match(html, /id="halves-summary">前后五分钟暂不可用，请核对离线文件版本/);
  for (const stats of [
    null,
    edited(m => { delete m[4].conflicts; }),
    edited(m => { m[1].duplicates--; m[1].conflicts++; }),
    edited(m => { m[10].endMs--; })
  ]) {
    const get = load(undefined, stats, stats ? undefined : 'opening-halves.js');
    get('opening-fixed').click();
    assert.equal(get('opening-halves').hidden, false);
    assert.equal(get('halves-details').hidden, true);
    assert.equal(get('halves-link').textContent, '查看前后五分钟对比说明');
    assert.equal(get('halves-rows').children.length + get('halves-values').children.length, 0);
    assert.match(get('opening-summary').textContent, /38 次 \/ 10 分钟/);
    get('opening-choices').children[2].click();
    assert.match(get('opening-summary').textContent, /117 次 \/ 20 分钟/);
    get('opening-rows').children[1].children[0].children[0].click();
    get('window-parts').children[1].click();
    assert.match(get('range').textContent, /第 13–24 段/);
    get('opening-fixed').click();
    assert.equal(get('opening-halves').hidden, true);
    assert.equal(get('review').hidden, false);
  }
  for (const skip of ['fixed-opening.js', 'opening-panel.js']) {
    const get = load(undefined, undefined, skip);
    assert.equal(get('opening-halves').hidden, true);
    assert.equal(get('halves-link').hidden, true);
    assert.equal(get('window-count').textContent, '30 次');
  }
});

test('固定变化区有跳转、读屏摘要、原生展开、行列标题、窄屏滚动及高对比边框', () => {
  assert.match(html, /id="halves-link" href="#opening-halves" hidden/);
  assert.match(html, /id="opening-halves" tabindex="-1" aria-labelledby="halves-title" aria-describedby="halves-summary" hidden/);
  assert.match(html, /<details id="halves-details" hidden>\s*<summary>逐场核对/);
  assert.match(html, /id="halves-scroll" tabindex="0" role="region" aria-label="逐场变化表/);
  assert.match(html, /每半段分母为固定场数 × 5 分钟/);
  assert.match(css, /#halves-scroll \{ overflow-x: auto/);
  assert.match(css, /#halves-rows button:focus-visible \{ outline-offset: -3px/);
  assert.match(css, /@media \(max-width: 42rem\)[\s\S]*#halves-values \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /forced-colors: active[\s\S]*#halves-values > div \{ border: 1px solid CanvasText/);
  const get = load();
  for (const m of html.matchAll(/(?:aria-(?:controls|labelledby|describedby)="|href="#)([^"]+)"/g)) {
    for (const id of m[1].split(/\s+/)) get(id);
  }
  assert.match(get('opening-scope').textContent, /固定后.*分开核对前后五分钟/);
  get('opening-fixed').click();
  for (const tr of get('halves-rows').children) {
    assert.equal(tr.children.length, 4);
    const th = tr.children[0];
    assert.equal(th.attrs.scope, 'row');
    const button = th.children[0];
    assert.equal(button.tag, 'button');
    assert.equal(button.type, 'button');
    assert.match(button.attrs['aria-label'], /查看场次 \d+ 全场复盘/);
    assert.equal(button.attrs['aria-controls'], 'panel');
  }
});

test('质量卡片显示校正分母、固定时区、误差声明和隐私边界', () => {
  const get = load();
  assert.equal(get('quality-panel').hidden, false);
  assert.match(get('quality-status').textContent, /守恒核验通过/);
  const text = get('quality-status').textContent + get('quality-items').textContent;
  assert.match(text, /互动分母/);
  assert.match(text, /UTC\+08:00/);
  assert.match(text, /显示误差/);
  assert.match(text, /隐私边界/);
  assert.match(text, /uid/);
  assert.match(text, /eventId/);
  assert.doesNotMatch(text, /uid\s*[:=]|eventId\s*[:=]/);
});
