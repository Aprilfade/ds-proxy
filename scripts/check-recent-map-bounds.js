'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('const RECENT_USER_COOLDOWN_MAX =');
const end = source.indexOf('const userLastKeyword = new Map();', start);
assert.ok(start >= 0 && end > start, '找不到有界 TTL Map 实现');

const helpers = new vm.Script(source.slice(start, end) +
  '\n;({ getRecentMapValue, setRecentMapValue })').runInNewContext({ Map, Date, Number });

const map = new Map();
helpers.setRecentMapValue(map, 'user-a', 1000, 30000, 3, 1000);
helpers.setRecentMapValue(map, 'user-b', 2000, 30000, 3, 2000);
helpers.setRecentMapValue(map, 'user-c', 3000, 30000, 3, 3000);
assert.equal(helpers.getRecentMapValue(map, 'user-a', 30000, 4000), 1000,
  '未过期的用户冷却时间必须保留');
assert.deepEqual(Array.from(map.keys()), ['user-b', 'user-c', 'user-a'],
  '读取命中项应刷新其最近使用顺序');

helpers.setRecentMapValue(map, 'user-d', 5000, 30000, 3, 5000);
assert.deepEqual(Array.from(map.keys()), ['user-c', 'user-a', 'user-d'],
  '达到容量上限后应淘汰最久未访问项');
assert.equal(map.size, 3, 'Map 大小不得超过配置上限');

assert.equal(helpers.getRecentMapValue(map, 'user-c', 30000, 35001), undefined,
  '超过 TTL 的用户冷却项必须失效');
assert.equal(map.has('user-c'), false, '读取过期项时必须删除，不能残留');
helpers.setRecentMapValue(map, 'user-e', 40000, 30000, 3, 40000);
assert.equal(map.has('user-a'), false,
  '写入时应顺带清理其他过期项，而不只清理当前 key');

helpers.setRecentMapValue(map, 'user-e', 41000, 30000, 3, 41000);
assert.equal(map.size, 1, '过期清理后只应保留尚未过期的 key');
assert.equal(helpers.getRecentMapValue(map, 'user-e', 30000, 41001), 41000,
  '更新后的时间戳应成为新的冷却起点');

assert.match(source, /getRecentMapValue\(userLastKeyword, key, KEYWORD_REPLY_USER_COOLDOWN_MS/,
  '关键词用户冷却读取必须经过 TTL 清理');
assert.match(source, /setRecentMapValue\(userLastKeyword, key, now, KEYWORD_REPLY_USER_COOLDOWN_MS, RECENT_USER_COOLDOWN_MAX/,
  '关键词用户冷却写入必须有容量上限');
assert.match(source, /getRecentMapValue\(userLastReply, uid, AI_REPLY_USER_COOLDOWN_MS/,
  '普通 AI 回复用户冷却读取必须经过 TTL 清理');
assert.match(source, /setRecentMapValue\(userLastReply, uid \|\| uname, Date\.now\(\), AI_REPLY_USER_COOLDOWN_MS, RECENT_USER_COOLDOWN_MAX\)/,
  '普通 AI 回复用户冷却写入必须有容量上限');
assert.match(source, /getRecentMapValue\(guiHandled, norm, GUI_HANDLED_TTL_MS/,
  'GUI 去重读取必须使用 15 秒 TTL');
assert.match(source, /setRecentMapValue\(guiHandled, key, Date\.now\(\), GUI_HANDLED_TTL_MS, GUI_HANDLED_MAX\)/,
  'GUI 去重写入必须有容量上限');

console.log('✓ 用户冷却 Map：TTL 过期、访问顺序、容量淘汰与更新语义通过');
console.log('✓ GUI 去重 Map：15 秒 TTL 与硬容量上限接入断言通过');
