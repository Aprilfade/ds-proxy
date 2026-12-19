#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'proxy-fix.js'), 'utf8');
const samples = JSON.parse(fs.readFileSync(path.join(__dirname, 'reply-samples.json'), 'utf8'));

const tierStart = source.indexOf('let bossUids =');
const tierEnd = source.indexOf('function tierStyle', tierStart);
const intentStart = source.indexOf('const MUTE_ASK =');
const intentEndMatch = /\\r?\\n\\r?\\nconst LEARN_INTERVAL_MS/.exec(source.slice(intentStart));
const intentEnd = intentEndMatch ? intentStart + intentEndMatch.index : -1;

assert.notEqual(tierStart, -1, '找不到粉丝档位规则');
assert.notEqual(tierEnd, -1, '找不到粉丝档位规则结束位置');
assert.notEqual(intentStart, -1, '找不到回复意图规则');
assert.notEqual(intentEnd, -1, '找不到回复意图规则结束位置');

const code = source.slice(tierStart, tierEnd) + '\\n' +
  source.slice(intentStart, intentEnd) +
  '\\n;({ fanTier, classifyDanmuRoute, shouldSearchReply })';
const rules = new vm.Script(code, { filename: 'proxy-fix.js:reply-routing' })
  .runInNewContext({ STARTUP_CFG: { bossUids: ['boss-sample'] } });

for (const sample of samples.cases) {
  const tier = rules.fanTier(sample.medalLevel, sample.guardLevel, sample.uid);
  const route = rules.classifyDanmuRoute(sample.text, sample.senderIsBoss);
  const search = rules.shouldSearchReply(sample.text);

  assert.equal(tier, sample.expectedTier, sample.name + '：粉丝档位不符');
  assert.equal(route, sample.expectedRoute, sample.name + '：回复路由不符');
  assert.equal(search, sample.expectedSearch, sample.name + '：联网搜索判断不符');

  if (sample.senderIsBoss) assert.equal(tier, 'boss', sample.name + '：老板标记与档位不一致');
}

console.log('✓ ' + samples.cases.length + ' 条 AI 回复路由样例通过（未调用模型、未发送弹幕）。');
