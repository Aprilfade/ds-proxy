'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('const scExempt = new Map();');
const end = source.indexOf('// 醒目留言金额：', start);
assert.ok(start >= 0 && end > start, '必须找到 SC 豁免名单实现');

let now = 1000;
class FakeDate extends Date { static now() { return now; } }
const code = source.slice(start, end) +
  '\n;({ scExempt, SC_EXEMPT_TTL_MS, SC_EXEMPT_MAX, isScExempt, addScExempt, clearScExempt })';
const api = new vm.Script(code).runInNewContext({ Map, Date: FakeDate, Number, pushLog() {} });

assert.equal(api.SC_EXEMPT_TTL_MS, 12 * 60 * 60 * 1000, '本场豁免有效期必须保持 12 小时');
assert.equal(api.SC_EXEMPT_MAX, 5000, '豁免名单必须有 5000 项硬上限');
api.addScExempt('uid-1', now);
assert.equal(api.isScExempt('uid-1'), true, '有效期内应豁免场控');
now += api.SC_EXEMPT_TTL_MS - 1;
assert.equal(api.isScExempt('uid-1'), true, '12 小时到期前仍应豁免');
now += 1;
assert.equal(api.isScExempt('uid-1'), false, '到达 12 小时边界时应失效');
assert.equal(api.scExempt.has('uid-1'), false, '访问过期项时必须删除');

api.addScExempt('uid-old', now);
now += api.SC_EXEMPT_TTL_MS;
api.addScExempt('uid-new', now);
assert.equal(api.scExempt.has('uid-old'), false, '新增豁免时应清理其他过期项');
assert.equal(api.scExempt.has('uid-new'), true, '新增用户豁免应保留');

for (let i = 0; i < api.SC_EXEMPT_MAX + 1; i++) api.addScExempt('uid-' + i, now + i);
assert.equal(api.scExempt.size, api.SC_EXEMPT_MAX, '高频 SC 场景下名单不得超过硬容量');
assert.equal(api.scExempt.has('uid-0'), false, '达到上限时应淘汰最早到期项');
assert.equal(api.scExempt.has('uid-5000'), true, '最新豁免应保留');

api.clearScExempt('测试换场');
assert.equal(api.scExempt.size, 0, '换场清理必须清空全部豁免记录');
assert.equal(api.isScExempt('uid-5000'), false, '换场后原用户不再豁免');

console.log('✓ SC 豁免：12 小时 TTL、过期清理与有效期边界通过');
console.log('✓ SC 豁免：5000 项硬容量、最早到期淘汰与换场清空通过');
