'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeCheckpoint, readCheckpoint, removeCheckpoint, recordSessionUsage, createEmptySessionUsage } = require('../session-checkpoint');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-session-checkpoint-'));
const sample = {
  version: 1, roomId: '12345', savedAt: 1700000000000,
  usage: { calls: 7, in: 1200, out: 340, cost: 0.0123 },
  stats: {
    startAt: 1699990000000, roomId: '12345', roomTitle: '测试房间', anchorUid: '9',
    danmu: 3, userCounts: [['甲', 2], ['乙', 1]], hours: Array(24).fill(0).map((v, i) => i === 2 ? 3 : v),
    words: [['测试', 4]], sc: 1, scSum: 30, gift: 2, giftSum: 5, guard: 0, guardSum: 0,
    violations: 1, warns: 1, bans: 0
  }
};
try {
  assert.equal(writeCheckpoint(dir, sample), true);
  const restored = readCheckpoint(dir, '12345');
  assert.deepEqual(restored.stats.userCounts, sample.stats.userCounts);
  assert.deepEqual(restored.stats.words, sample.stats.words);
  assert.equal(restored.stats.danmu, 3);
  const emptyUsage = createEmptySessionUsage();
  assert.deepEqual(emptyUsage, { calls: 0, in: 0, out: 0, cost: 0 });
  emptyUsage.calls = 3;
  assert.deepEqual(createEmptySessionUsage(), { calls: 0, in: 0, out: 0, cost: 0 }, '新场次用量必须创建独立零值对象');
  const usageUpdate = createEmptySessionUsage();
  let usageSchedules = 0;
  recordSessionUsage(usageUpdate, 100, 25, 0.004, () => usageSchedules++);
  assert.deepEqual(usageUpdate, { calls: 1, in: 100, out: 25, cost: 0.004 });
  assert.equal(usageSchedules, 1, '每次 AI 用量更新都必须调度场次检查点');
  assert.deepEqual(restored.usage, sample.usage, 'AI 用量必须随检查点恢复');
  const invalidUsage = { ...sample, usage: 'invalid' };
  assert.throws(() => require('../session-checkpoint').validateSnapshot(invalidUsage, '12345'), /检查点用量对象无效/);
  const negativeUsage = { ...sample, usage: { ...sample.usage, cost: -1 } };
  assert.throws(() => require('../session-checkpoint').validateSnapshot(negativeUsage, '12345'), /检查点用量字段无效/);
  const legacy = { ...sample }; delete legacy.usage;
  writeCheckpoint(dir, legacy);
  assert.deepEqual(readCheckpoint(dir, '12345').usage, { calls: 0, in: 0, out: 0, cost: 0 }, '旧版检查点缺少用量字段时应兼容为零');
  writeCheckpoint(dir, sample);
  assert.equal(readCheckpoint(dir, '99999'), null, '不同房间不能读取其他房间检查点');

  const file = path.join(dir, 'session-12345.json');
  fs.writeFileSync(file, '{broken');
  assert.throws(() => readCheckpoint(dir, '12345'), SyntaxError, '损坏检查点必须显式报错');
  writeCheckpoint(dir, sample);
  const previous = fs.readFileSync(file, 'utf8');
  const failingFs = Object.create(fs);
  failingFs.renameSync = () => { const e = new Error('simulated rename failure'); e.code = 'EIO'; throw e; };
  assert.throws(() => writeCheckpoint(dir, sample, failingFs), /simulated rename failure/);
  assert.equal(fs.readFileSync(file, 'utf8'), previous, '更新失败必须保留上一份完整检查点');
  assert.equal(fs.readdirSync(dir).some(name => name.includes('.tmp-')), false, '失败必须清理临时文件');

  writeCheckpoint(dir, sample);
  assert.deepEqual(readCheckpoint(dir, '12345').stats.userCounts, sample.stats.userCounts, '重复读取恢复必须保持一致');
  assert.equal(removeCheckpoint(dir, '12345'), true);
  assert.equal(readCheckpoint(dir, '12345'), null);
  assert.equal(removeCheckpoint(dir, '12345'), false);
  console.log('✓ 场次检查点：原子写入与重启恢复');
  console.log('✓ 场次检查点：房间隔离、损坏检测、失败清理及幂等删除');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
