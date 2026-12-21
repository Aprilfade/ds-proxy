'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('let reportTempCounter = 0;');
const end = source.indexOf('// 从一堆历史弹幕记录', start);
assert.ok(start >= 0 && end > start, '必须找到 saveReport 实现');
const implementation = source.slice(start, end);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-report-test-'));
const logs = [];
const sandbox = { fs, path, process, REPORTS_DIR: dir, pushLog: (...args) => logs.push(args) };
vm.runInNewContext(implementation + '\nthis.saveReport = saveReport;', sandbox);

try {
  const original = { id: '20261222120000', danmu: 10 };
  assert.equal(sandbox.saveReport(original), true, '首次保存应成功');
  assert.equal(original.id, '20261222120000', '无冲突时保持原 ID');
  const originalPath = path.join(dir, 'report-20261222120000.json');
  const originalText = fs.readFileSync(originalPath, 'utf8');
  assert.equal(JSON.parse(originalText).danmu, 10, '原始报告内容应完整写入');

  const collision = { id: '20261222120000', danmu: 99 };
  assert.equal(sandbox.saveReport(collision), true, '相同秒级 ID 应分配新文件');
  assert.equal(collision.id, '20261222120000-2', '碰撞时应分配递增后缀');
  const secondPath = path.join(dir, 'report-20261222120000-2.json');
  assert.equal(JSON.parse(fs.readFileSync(secondPath, 'utf8')).id, collision.id,
    '报告 ID 必须与实际文件名一致');
  assert.equal(fs.readFileSync(originalPath, 'utf8'), originalText, '碰撞保存不得覆盖旧报告');

  const failingFs = Object.create(fs);
  failingFs.openSync = fs.openSync.bind(fs);
  failingFs.writeFileSync = () => { throw new Error('simulated disk full'); };
  failingFs.closeSync = fs.closeSync.bind(fs);
  failingFs.unlinkSync = fs.unlinkSync.bind(fs);
  failingFs.fsyncSync = fs.fsyncSync.bind(fs);
  const failDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-report-fail-'));
  const failSandbox = {
    fs: failingFs, path, process, REPORTS_DIR: failDir,
    pushLog: (...args) => logs.push(args)
  };
  vm.runInNewContext(implementation + '\nthis.saveReport = saveReport;', failSandbox);
  const failed = { id: 'failed-report', danmu: 1 };
  assert.equal(failSandbox.saveReport(failed), false, '磁盘写入失败应返回 false');
  assert.deepEqual(fs.readdirSync(failDir), [], '写入失败后必须清理不完整报告文件');
  assert.ok(logs.some(args => String(args[1]).includes('simulated disk full')),
    '写入失败应记录错误日志');
  fs.rmSync(failDir, { recursive: true, force: true });

  console.log('✓ 复盘报告：秒级 ID 冲突使用独立后缀，不覆盖既有报告');
  console.log('✓ 复盘报告：ID 与文件名一致，写入失败清理不完整文件');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
