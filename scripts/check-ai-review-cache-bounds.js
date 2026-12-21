'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('const AI_REVIEW_CACHE_TTL_MS =');
const end = source.indexOf('const aiReviewCache = new Map();', start);
assert.ok(start >= 0 && end > start, '必须找到 AI 复核缓存 helper');

let now = 1000;
class FakeDate extends Date { static now() { return now; } }
const code = source.slice(start, end) +
  '\nconst aiReviewCache = new Map(); const attackCache = new Map();' +
  '\n;({ AI_REVIEW_CACHE_TTL_MS, AI_REVIEW_CACHE_MAX, getAiReviewCache, setAiReviewCache, aiReviewCache, attackCache })';
const api = new vm.Script(code).runInNewContext({ Map, Date: FakeDate, Number });

assert.equal(api.AI_REVIEW_CACHE_TTL_MS, 600000, '审核缓存有效期应保持 10 分钟');
assert.equal(api.AI_REVIEW_CACHE_MAX, 500, '广告审核缓存默认上限应为 500');
api.setAiReviewCache(api.aiReviewCache, 'a', true, now, 3);
now += 1;
api.setAiReviewCache(api.aiReviewCache, 'b', false, now, 3);
now += 1;
api.setAiReviewCache(api.aiReviewCache, 'c', true, now, 3);
assert.equal(api.getAiReviewCache(api.aiReviewCache, 'a', now), true, '缓存命中应返回原审核结果');
assert.deepEqual(Array.from(api.aiReviewCache.keys()), ['b', 'c', 'a'], '命中后应刷新 LRU 顺序');
now += 1;
api.setAiReviewCache(api.aiReviewCache, 'd', false, now, 3);
assert.deepEqual(Array.from(api.aiReviewCache.keys()), ['c', 'a', 'd'], '超过容量时应淘汰最久未访问项');
assert.equal(api.aiReviewCache.size, 3, '缓存不得超过配置容量');
assert.equal(api.getAiReviewCache(api.aiReviewCache, 'c', now + api.AI_REVIEW_CACHE_TTL_MS), undefined,
  '超过 10 分钟的缓存必须失效');
assert.equal(api.aiReviewCache.has('c'), false, '读取过期缓存时必须删除');

api.setAiReviewCache(api.attackCache, 'x', true, now, 2);
api.setAiReviewCache(api.attackCache, 'y', false, now, 2);
api.setAiReviewCache(api.attackCache, 'z', true, now, 2);
assert.deepEqual(Array.from(api.attackCache.keys()), ['y', 'z'], '护主缓存必须应用独立的 300 项上限参数（测试中缩小为 2）');
assert.equal(api.attackCache.size, 2, '护主缓存必须受容量限制');

assert.match(source, /getAiReviewCache\(aiReviewCache, key\)/, '广告审核读取必须使用有界缓存');
assert.match(source, /setAiReviewCache\(aiReviewCache, key, bad\)/, '广告审核写入必须使用有界缓存');
assert.match(source, /getAiReviewCache\(attackCache, key\)/, '护主审核读取必须使用有界缓存');
assert.match(source, /setAiReviewCache\(attackCache, key, bad, Date\.now\(\), 300\)/, '护主审核写入必须保持 300 项上限');

console.log('✓ AI 审核缓存：10 分钟 TTL、LRU 顺序、过期清理与硬容量通过');
console.log('✓ 广告审核与护主审核：均接入有界缓存 helper，独立容量配置通过');
