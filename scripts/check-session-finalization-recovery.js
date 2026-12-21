'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { writeCheckpoint, readCheckpoint } = require('../session-checkpoint');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const finalizeStart = source.indexOf('function findFinalizedSession(sessionKey)');
const finalizeEnd = source.indexOf('let reportTempCounter = 0;', finalizeStart);
assert.ok(finalizeStart >= 0 && finalizeEnd > finalizeStart, '必须定位报告去重和场次收尾实现');
const finalizeImplementation = source.slice(finalizeStart, finalizeEnd);
const restoreStart = source.indexOf('function restoreSessionCheckpoint()');
const restoreEnd = source.indexOf('\nrestoreSessionCheckpoint();', restoreStart);
assert.ok(restoreStart >= 0 && restoreEnd > restoreStart, '必须定位真实检查点恢复实现');
const restoreImplementation = source.slice(restoreStart, restoreEnd);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-finalize-recovery-'));
try {
  const sessionKey = '12345:1700000000000';
  const reportPath = path.join(dir, 'report-20261222120000.json');
  const checkpointPath = path.join(dir, 'session-12345.json');
  const otherRoomCheckpointPath = path.join(dir, 'session-99999.json');
  const publishedReport = {
    id: '20261222120000',
    sessionKey,
    roomId: '12345',
    danmu: 42,
    usage: { calls: 3, in: 100, out: 50, cost: 0.012 }
  };
  fs.writeFileSync(reportPath, JSON.stringify(publishedReport));

  const stats = {
    roomId: '12345', startAt: 1700000000000, roomTitle: 'test', anchorUid: '1',
    danmu: 42, sc: 0, scSum: 0, gift: 0, giftSum: 0, guard: 0, guardSum: 0,
    violations: 0, warns: 0, bans: 0,
    userCounts: [['viewer', 42]], words: [], hours: new Array(24).fill(0)
  };
  writeCheckpoint(dir, {
    version: 1, roomId: '12345', savedAt: Date.now(),
    usage: { calls: 3, in: 100, out: 50, cost: 0.012 }, stats
  });
  writeCheckpoint(dir, {
    version: 1, roomId: '99999', savedAt: Date.now(),
    usage: { calls: 0, in: 0, out: 0, cost: 0 },
    stats: { ...stats, roomId: '99999', userCounts: [['other', 1]] }
  });

  let removeAttempts = 0;
  let reportWrites = 0;
  const logs = [];
  const sandbox = {
    fs, path, REPORTS_DIR: dir, ROOM_ID: '12345', readCheckpoint,
    checkpointBlockedRooms: new Set(),
    sessionStats: null,
    sessionUsage: { calls: 0, in: 0, out: 0, cost: 0 },
    sessionCheckpointTimer: null,
    checkpointRetryController: { cancel() {} },
    reportRetryController: { cancel() {} },
    createEmptySessionUsage: () => ({ calls: 0, in: 0, out: 0, cost: 0 }),
    removeCheckpoint(directory, roomId) {
      removeAttempts++;
      if (removeAttempts <= 2) {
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

  vm.runInNewContext(restoreImplementation + '\n' + finalizeImplementation +
    '\nthis.restoreSessionCheckpoint = restoreSessionCheckpoint;' +
    '\nthis.finalizeSessionStats = finalizeSessionStats;', sandbox);

  // 首次启动：调用生产代码的真实恢复函数，而不是手工构造 sessionStats。
  sandbox.restoreSessionCheckpoint();
  assert.equal(sandbox.sessionStats.roomId, '12345');
  assert.equal(sandbox.sessionStats.userCounts.get('viewer'), 42);
  assert.equal(sandbox.sessionUsage.calls, 3);
  const first = sandbox.finalizeSessionStats('测试恢复');
  assert.equal(first.sessionKey, sessionKey);
  assert.equal(removeAttempts, 1);
  assert.equal(fs.existsSync(checkpointPath), true, '首次清理失败时检查点必须保留');
  assert.equal(sandbox.sessionStats, null);
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 });

  // 模拟进程重启：重新执行真实 restoreSessionCheckpoint，再次清理失败。
  sandbox.sessionStats = null;
  sandbox.sessionUsage = { calls: 0, in: 0, out: 0, cost: 0 };
  sandbox.restoreSessionCheckpoint();
  assert.equal(sandbox.sessionStats.roomId, '12345');
  assert.equal(sandbox.sessionUsage.calls, 3);
  const second = sandbox.finalizeSessionStats('第一次重启后恢复');
  assert.equal(second.sessionKey, sessionKey);
  assert.equal(removeAttempts, 2);
  assert.equal(fs.existsSync(checkpointPath), true, '持续清理失败时检查点必须继续保留');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 });

  // 再次模拟重启，清理权限恢复。
  sandbox.sessionStats = null;
  sandbox.sessionUsage = { calls: 0, in: 0, out: 0, cost: 0 };
  sandbox.restoreSessionCheckpoint();
  assert.equal(sandbox.sessionStats.roomId, '12345');
  const third = sandbox.finalizeSessionStats('第二次重启后恢复');
  assert.equal(third.sessionKey, sessionKey);
  assert.equal(removeAttempts, 3);
  assert.equal(fs.existsSync(checkpointPath), false, '清理恢复后检查点应删除');
  assert.equal(fs.existsSync(otherRoomCheckpointPath), true, '清理一个房间不得删除其他房间检查点');
  assert.equal(fs.readdirSync(dir).filter(name => /^report-[\d-]+\.json$/.test(name)).length, 1);
  assert.equal(reportWrites, 0, '已存在报告不得再次发布');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 });
  assert.ok(logs.filter(entry => entry.message.includes('检查点清理失败')).length >= 2);

  console.log('✓ 真实检查点恢复：连续重启后识别已发布报告并重试清理');
  console.log('✓ 重复恢复不重复发布，AI 用量归零，其他房间检查点保留');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
