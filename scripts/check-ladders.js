#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('const DEFAULT_LADDER_MINUTES =');
const endMatch = /\r?\n\r?\nlet violationDB/.exec(source.slice(start));
const end = endMatch ? start + endMatch.index : -1;
assert.notEqual(start, -1, '找不到阶梯配置辅助函数');
assert.notEqual(end, -1, '找不到阶梯配置辅助函数结束位置');

function loadHelpers(config) {
  const code = source.slice(start, end) +
    '\n;({ validateLadderMinutes, ladderLabel, buildLadder, ladderMinutes, LADDER })';
  return new vm.Script(code, { filename: 'proxy-fix.js:ladder-config' })
    .runInNewContext({ STARTUP_CFG: config || {} });
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const defaults = loadHelpers({});
assert.deepEqual(plain(defaults.ladderMinutes), [0, 10, 60, 1440]);
assert.deepEqual(plain(defaults.LADDER.map(x => x.label)), ['警告', '禁言10分钟', '禁言1小时', '禁言24小时']);

const legacy = loadHelpers({ enableLadder: false });
assert.deepEqual(plain(legacy.ladderMinutes), [0, 10, 60, 1440], '旧配置缺少阶梯字段时应保留默认行为');

const custom = loadHelpers({ ladderMinutes: [0, 5, 30, 180] });
assert.deepEqual(plain(custom.ladderMinutes), [0, 5, 30, 180]);
assert.deepEqual(plain(custom.LADDER.map(x => x.label)), ['警告', '禁言5分钟', '禁言30分钟', '禁言3小时']);

for (const invalid of [
  null,
  [],
  [10, 60],
  [0, 60, 30],
  [0, 1.5],
  [0, 43201],
  [0, 1, 2, 3, 4, 5, 6, 7, 8]
]) {
  assert.equal(custom.validateLadderMinutes(invalid), null, '应拒绝无效阶梯：' + JSON.stringify(invalid));
}

console.log('✓ 阶梯配置默认值、旧配置兼容、自定义值和输入校验均通过。');
