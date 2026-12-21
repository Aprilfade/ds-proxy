'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('function findFinalizedSession(sessionKey)');
const end = source.indexOf('let reportTempCounter = 0;', start);
assert.ok(start >= 0 && end > start, '必须定位报告去重恢复和场次收尾实现');
const implementation = source.slice(start, end);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-finalize-recovery-'));
try {
  const sessionKey = '12345:1700000000000';
  const reportPath = path.join(dir, 'report-20261222120000.json');
  const checkpointPath = path.join(dir, 'session-12345.json');
  const publishedReport = {
    id: '20261222120000',
    sessionKey,
    roomId: '12345',
    danmu: 42,
    usage: { calls: 3, in: 100, out: 50, cost: 0.012 }
  };
  fs.writeFileSync(reportPath, JSON.stringify(publishedReport));
  fs.writeFileSync(checkpointPath, JSON.stringify({ sessionKey, stale: true }));

  let removeAttempts = 0;
  let reportWrites = 0;
  const logs = [];
  const sandbox = {
    fs, path, REPORTS_DIR: dir,
    sessionStats: { roomId: '12345', startAt: 1700000000000, danmu: 42, sc: 0, gift: 0, guard: 0 },
    sessionUsage: { calls: 3, in: 100, out: 50, cost: 0.012 },
    sessionCheckpointTimer: null,
    checkpointRetryController: { cancel() {} },
    reportRetryController: { cancel() {} },
    createEmptySessionUsage: () => ({ calls: 0, in: 0, out: 0, cost: 0 }),
    removeCheckpoint(directory, roomId) {
      removeAttempts++;
      if (removeAttempts === 1) {
        const error = new Error('simulated checkpoint cleanup failure');
        error.code = 'EACCES';
        throw error;
      }
      const target = path.join(directory, 'session-' + roomId + '.json');
      try { fs.unlinkSync(target); return true; }
      catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    },
    saveReport() { reportWrites++; return true; },
    pushLog(level, message) { logs.push({ level, message }); },
    clearTimeout() {}
  };

  vm.runInNewContext(implementation +
    '\nthis.findFinalizedSession = findFinalizedSession;' +
    '\nthis.finalizeSessionStats = finalizeSessionStats;', sandbox);

  const first = sandbox.finalizeSessionStats('测试恢复');
  assert.equal(first.sessionKey, sessionKey, '首次收尾应识别已经发布的报告');
  assert.equal(removeAttempts, 1);
  assert.equal(fs.existsSync(checkpointPath), true, '清理失败时检查点必须保留');
  assert.equal(sandbox.sessionStats, null, '本进程应结束该场次，不能重复累计');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 },
    '去重收尾必须清零场次 AI 用量');

  // 模拟进程重启：从未删除的旧检查点恢复同一场次和用量。
  sandbox.sessionStats = {
    roomId: '12345', startAt: 1700000000000, danmu: 42, sc: 0, gift: 0, guard: 0
  };
  sandbox.sessionUsage = { calls: 3, in: 100, out: 50, cost: 0.012 };
  const second = sandbox.finalizeSessionStats('重启后恢复');
  assert.equal(second.sessionKey, sessionKey, '重启后必须再次命中同一份已发布报告');
  assert.equal(removeAttempts, 2, '重启后应重试清理残留检查点');
  assert.equal(fs.existsSync(checkpointPath), false, '第二次清理成功后检查点应删除');
  assert.equal(fs.readdirSync(dir).filter(name => /^report-[\\d-]+\\.json$/.test(name)).length, 1,
    '重复恢复不得生成第二份报告');
  assert.equal(reportWrites, 0, '已存在报告的恢复路径不得再次发布报告');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 },
    '重启去重后不得把旧场次 AI 用量带入下一场');
  assert.ok(logs.some(entry => entry.message.includes('检查点清理失败')),
    '首次清理失败应留下可诊断日志');

  console.log('✓ 报告已发布但检查点清理失败：重启后命中同一报告并重试清理');
  console.log('✓ 重复恢复不重复发布，AI 用量归零，场次数据不串场');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
