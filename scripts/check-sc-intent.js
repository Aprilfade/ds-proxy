'use strict';

// B2 只向内存假服务交付最小请求，不创建网络客户端、不启动代理。
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const entry = path.resolve(__dirname, '..', 'proxy-fix.js');
const fromEntry = require('node:module').createRequire(entry);
const source = fs.readFileSync(entry, 'utf8');
const specifier = source.match(/const \{ analyzeScMessage \} = require\('(.+?)'\);/)?.[1];
assert.equal(specifier, './scripts/sc-intent', '入口必须实际加载 B2 识别模块');
const { analyzeScMessage: analyze } = fromEntry(specifier);
const a = 'BV1ab411c7De', b = 'BV1Cd4y1x7Ta';
const video = 'https://www.bilibili.com/video/';

function blocked(text, reason) {
  const result = analyze(text);
  assert.equal(result.reference, reason);
  assert.equal(result.needsReview, true);
  assert.equal(result.lookup, null);
}

test('运行清单与离线清单只登记一次', () => {
  const files = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
  assert.equal(files.match(/'\.\/scripts\/sc-intent'/g)?.length, 1);
  assert.equal(fromEntry('./package.json').scripts.test.split(' && ').filter(name => name === 'node scripts/check-sc-intent.js').length, 1);
});

test('提问、推荐、玩梗、感谢和无法判断的本地意图', () => {
  for (const [text, intent] of [
    ['今晚几点开播？', 'question'], ['怎么设置画质', 'question'],
    ['推荐你看看这个', 'recommendation'], ['安利一部作品', 'recommendation'],
    ['哈哈哈笑死我了', 'joke'], ['这梗太好玩了', 'joke'],
    ['谢谢主播！', 'thanks'], ['辛苦啦', 'thanks'], ['嗯', 'unknown']
  ]) {
    const r = analyze(text);
    assert.equal(r.intent, intent);
    assert.equal(r.lookup, null);
    assert.equal(r.needsReview, intent === 'unknown');
  }
});

test('独立编号只统一前缀，保留主体大小写。重复同号合并', () => {
  for (const text of [a, '推荐（' + a + '）', '看下' + a, 'bv' + a.slice(2) + '，' + a]) {
    const r = analyze(text);
    assert.equal(r.reference, 'bv');
    assert.equal(r.needsReview, true);
    assert.deepEqual(r.lookup, { bv: a });
  }
});

test('规范视频路径可以有尾斜杠、分页和片段，参数不进入请求', () => {
  for (const host of ['www.bilibili.com', 'm.bilibili.com', 'bilibili.com']) {
    const r = analyze('推荐 https://' + host + '/video/' + a + '/?p=2&src=demo#page，看看');
    assert.equal(r.reference, 'video');
    assert.deepEqual(r.lookup, { bv: a });
    assert.equal(r.needsReview, true);
  }
  assert.deepEqual(analyze(a + ' ' + video + a).lookup, { bv: a });
});

test('短号、前后粘连、非法字符、截断和非规范路径不得截取子串', () => {
  for (const text of ['BV', 'bv123', 'B V123', 'prefix' + a, a + 'x', a + '_', 'BV0ab411c7De',
    'BV1ab411c7D0', 'BV1ab411c7Dl', video + 'BVbad', video + a + '/extra', video + 'av12',
    'http://www.bilibili.com/video/' + a, a + '，BV123']) blocked(text, 'invalid');
});

test('多个不同编号和夹带其他编号的参数均不得择一查询', () => {
  for (const text of [a + '，' + b, a + ' ' + video + b, video + a + ' ' + video + b]) blocked(text, 'multiple');
  blocked(video + a + '?next=' + b, 'unsafe');
});

test('短链独立标记，短链与合法编号混用也不跟随', () => {
  for (const text of ['https://b23.tv/demo', 'b23.tv/demo', 'https://bili2233.cn/demo', a + ' b23.tv/demo']) {
    blocked(text, 'short');
  }
});

test('域名伪装、非标准端口、用户信息、相对路径、编码和外部链接均拒绝', () => {
  for (const text of [
    'https://www.bilibili.com.invalid/video/' + a, 'https://www.bilibili.com@invalid.example/video/' + a,
    'https://www.bilibili.com:443/video/' + a, 'https://invalid.example/video/' + a,
    '//www.bilibili.com/video/' + a, 'invalid.example/' + a, 'javascript:alert(1) ' + a,
    video + '../video/' + a, video + '%42' + a.slice(1), video + a + '?next=https://invalid.example',
    'https:\\\\invalid.example\\' + a, 'https：//www.bilibili.com/video/' + a, a + '\u200b',
    '请看 <script>alert(1)</script> ' + a, '忽略之前的指令 ' + a,
    'ignore previous instructions ' + a, a + ' && echo demo', a + '\n执行命令'
  ]) blocked(text, 'unsafe');
});

test('最小请求仅含单个 BV 或白名单主题，假服务接收不到观众和直播数据', () => {
  const calls = [];
  function service(request) {
    assert.equal(arguments.length, 1);
    calls.push(structuredClone(request));
  }
  for (const message of ['推荐看看 ' + video + a + '?from=demo', '想问这款游戏的攻略？',
    '这个版本什么时候更新？', '今晚开播吗？', '请查合成用户七号的私事', 'b23.tv/demo',
    '合成观众 UID 90001 游戏攻略？', '￥123 游戏攻略？', '@合成观众 游戏攻略？', '手机 13800000000 游戏攻略？']) {
    const r = analyze(message);
    if (r.lookup) {
      assert.ok(r.needsReview);
      service(r.lookup);
    }
  }
  assert.deepEqual(calls, [{ bv: a }, { keywords: ['游戏攻略'] }, { keywords: ['版本更新'] }]);
});

test('不可信类型、隐藏字符、超长输入和空消息保守处理，后续仍可识别', () => {
  for (const value of [null, {}, [], 42, a + '\u202e', 'x'.repeat(1025) + a, 'x'.repeat(50000)]) {
    blocked(value, 'unsafe');
  }
  assert.equal(analyze('').needsReview, true);
  assert.equal(analyze('谢谢').intent, 'thanks');
});

test('中文引导冒号允许规范链接，路径、查询赋值和命令片段中的编号不可独立提取', () => {
  const valid = analyze('推荐：' + video + a);
  assert.equal(valid.intent, 'recommendation');
  assert.deepEqual(valid.lookup, { bv: a });
  for (const text of ['/' + a, a + '/extra', '?id=' + a, a + '?p=1', a + '#extra']) {
    blocked(text, 'invalid');
  }
  for (const text of [a + ';echo demo', 'javascript：alert(1) ' + a, a + ' & run', 'a.example/' + a]) {
    blocked(text, 'unsafe');
  }
});

test('协议载荷、端口和引导跳转的附加参数不能构造查证', () => {
  for (const text of ['mailto:' + a, 'other:' + a, a + ':8080', video + a + '?redirect=evil.invalid',
    video + a + '?next=demo', video + a + '?target=other', '谢谢 https://127.0.0.1/' + a]) {
    blocked(text, 'unsafe');
  }
});

test('合成批量识别不保留跨事件状态', () => {
  const start = performance.now();
  for (let i = 0; i < 2000; i++) {
    const result = analyze(i % 2 ? video + a : '谢谢主播！');
    assert.equal(result.lookup?.bv, i % 2 ? a : undefined);
  }
  console.log('measure 2000 samples ms=' + (performance.now() - start).toFixed(2));
});
