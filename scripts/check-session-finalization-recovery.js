'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { writeCheckpoint, readCheckpoint } = require('../session-checkpoint');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('function findFinalizedSession(sessionKey)');
const end = source.indexOf('let reportTempCounter = 0;', start);
assert.ok(start >= 0 && end > start, '必须定位报告去重恢复和场次收尾实现');
const implementation = source.slice(start, end);
const restoreStart = source.indexOf('function restoreSessionCheckpoint()');
const restoreEnd = source.indexOf('\\nrestoreSessionCheckpoint();', restoreStart);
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
  writeCheckpoint(dir, {
    version: 1, roomId: '12345', savedAt: Date.now(),
    usage: { calls: 3, in: 100, out: 50, cost: 0.012 },
    stats: {
      roomId: '12345', startAt: 1700000000000, roomTitle: 'test', anchorUid: '1',
      danmu: 42, sc: 0, scSum: 0, gift: 0, giftSum: 0, guard: 0, guardSum: 0,
      violations: 0, warns: 0, bans: 0,
      userCounts: [['viewer', 42]], words: [], hours: new Array(24).fill(0)
    }
  });
  writeCheckpoint(dir, {
    version: 1, roomId: '99999', savedAt: Date.now(),
    usage: { calls: 0, in: 0, out: 0, cost: 0 },
    stats: {
      roomId: '99999', startAt: 1700000000000, roomTitle: 'other', anchorUid: '2',
      danmu: 1, sc: 0, scSum: 0, gift: 0, giftSum: 0, guard: 0, guardSum: 0,
      violations: 0, warns: 0, bans: 0,
      userCounts: [['other', 1]], words: [], hours: new Array(24).fill(0)
    }
  });

  let removeAttempts = 0;
  let reportWrites = 0;
  const logs = [];
  const sandbox = {
    fs, path, REPORTS_DIR: dir, ROOM_ID: '12345', readCheckpoint, checkpointBlockedRooms: new Set(),
    sessionStats: { roomId: '12345', startAt: 1700000000000, danmu: 42, sc: 0, gift: 0, guard: 0 },
    sessionUsage: { calls: 3, in: 100, out: 50, cost: 0.012 },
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
  const second = sandbox.finalizeSessionStats('第一次重启后恢复');
  assert.equal(second.sessionKey, sessionKey, '重启后必须再次命中同一份已发布报告');
  assert.equal(removeAttempts, 2, '清理持续失败时每次恢复都应重新尝试');
  assert.equal(fs.existsSync(checkpointPath), true, '持续清理失败时检查点必须继续保留');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 },
    '重复去重收尾仍必须清零旧场次 AI 用量');

  // 再模拟一次重启，第三次清理成功。
  sandbox.sessionStats = {
    roomId: '12345', startAt: 1700000000000, danmu: 42, sc: 0, gift: 0, guard: 0
  };
  sandbox.sessionUsage = { calls: 3, in: 100, out: 50, cost: 0.012 };
  const third = sandbox.finalizeSessionStats('第二次重启后恢复');
  assert.equal(third.sessionKey, sessionKey);
  assert.equal(removeAttempts, 3, '权限恢复后应再次尝试删除残留检查点');
  assert.equal(fs.existsSync(checkpointPath), false, '清理恢复后检查点应删除');
  assert.equal(fs.existsSync(otherRoomCheckpointPath), true, '清理一个房间不得删除其他房间检查点');
  assert.equal(fs.readdirSync(dir).filter(name => /^report-[\d-]+\.json$/.test(name)).length, 1,
    '多次恢复不得生成第二份报告');
  assert.equal(reportWrites, 0, '已存在报告的恢复路径不得再次发布报告');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 },
    '最终去重后不得把旧场次 AI 用量带入下一场');
  assert.ok(logs.filter(entry => entry.message.includes('检查点清理失败')).length >= 2,
    '连续清理失败应留下可诊断日志');

  console.log('✓ 报告已发布但检查点清理失败：重启后命中同一报告并重试清理');
  console.log('✓ 重复恢复不重复发布，AI 用量归零，场次数据不串场');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
