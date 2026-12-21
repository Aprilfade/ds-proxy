'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const helperStart = source.indexOf('function getRecentMapValue(');
const helperEnd = source.indexOf('const userLastKeyword = new Map();', helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, '必须找到有界 TTL Map helpers');
const dedupeStart = source.indexOf('const RECENT_DANMU_TTL_MS =');
const dedupeEnd = source.indexOf('\nfunction onDanmu(json)', dedupeStart);
assert.ok(dedupeStart >= 0 && dedupeEnd > dedupeStart, '必须找到 recentDanmu 去重实现');
let now = 1000;
class FakeDate extends Date { static now() { return now; } }
const sandbox = { Map, Date: FakeDate };
const code = source.slice(helperStart, helperEnd) + '\n' + source.slice(dedupeStart, dedupeEnd) + '\n;({ recentDanmu, isDuplicate, RECENT_DANMU_MAX, RECENT_DANMU_TTL_MS, RECENT_DANMU_DUPLICATE_WINDOW_MS })';
const api = new vm.Script(code).runInNewContext(sandbox);
assert.equal(api.RECENT_DANMU_DUPLICATE_WINDOW_MS, 15000, '重复判定窗口必须保持 15 秒');
assert.equal(api.RECENT_DANMU_TTL_MS, 60000, '缓存 TTL 必须保持 60 秒');
assert.equal(api.RECENT_DANMU_MAX, 5000, '必须设置 5000 项硬上限');
assert.equal(api.isDuplicate('u1', 'hello'), false, '首次弹幕不能判重');
now += 14999;
assert.equal(api.isDuplicate('u1', 'hello'), true, '15 秒窗口内同用户同文本必须判重');
now += 1;
assert.equal(api.isDuplicate('u1', 'hello'), false, '超过 15 秒后相同弹幕应重新放行');
assert.equal(api.isDuplicate('u2', 'hello'), false, '不同用户相同文本不能互相判重');
now += 60001;
assert.equal(api.isDuplicate('u3', 'new'), false, '新弹幕应正常记录');
assert.equal(api.recentDanmu.size, 1, '写入时必须清理超过 60 秒的旧缓存');
for (let i = 0; i < api.RECENT_DANMU_MAX + 1; i++) { now++; api.isDuplicate('user-' + i, 'message-' + i); }
assert.equal(api.recentDanmu.size, api.RECENT_DANMU_MAX, '高吞吐下 Map 不得超过硬容量');
assert.equal(api.recentDanmu.has('user-0|message-0'), false, '达到上限时应淘汰最旧记录');
assert.equal(api.recentDanmu.has('user-5000|message-5000'), true, '最新记录必须保留');
assert.match(source, /getRecentMapValue\(recentDanmu, key, RECENT_DANMU_DUPLICATE_WINDOW_MS, now\)/, '判重读取必须走 15 秒窗口');
assert.match(source, /setRecentMapValue\(recentDanmu, key, now, RECENT_DANMU_TTL_MS, RECENT_DANMU_MAX, now\)/, '写入必须同时执行 TTL 清理与硬容量淘汰');

console.log('✓ recentDanmu：15 秒重复窗口、60 秒 TTL 与跨用户隔离通过');
console.log('✓ recentDanmu：高吞吐场景硬容量 5000 与最旧记录淘汰通过');
