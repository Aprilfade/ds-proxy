'use strict';

const assert = require('node:assert/strict');
const { recordViolationStats } = require('../session-checkpoint');

const warnings = { violations: 0, warns: 0, bans: 0 };
let warningSchedules = 0;
recordViolationStats(warnings, { hours: 0, minutes: 0 }, () => warningSchedules++);
assert.deepEqual(warnings, { violations: 1, warns: 1, bans: 0 });
assert.equal(warningSchedules, 1, '警告统计更新后必须调度检查点');

const bans = { violations: 4, warns: 2, bans: 2 };
let banSchedules = 0;
recordViolationStats(bans, { hours: 1, minutes: 0 }, () => banSchedules++);
assert.deepEqual(bans, { violations: 5, warns: 2, bans: 3 });
assert.equal(banSchedules, 1, '封禁统计更新后必须调度检查点');

recordViolationStats(bans, { hours: 0, minutes: 10 }, () => banSchedules++);
assert.equal(bans.bans, 4, '分钟封禁同样计入 bans');
assert.equal(banSchedules, 2);
console.log('✓ 复盘违规统计：警告、小时封禁、分钟封禁均触发检查点调度');
