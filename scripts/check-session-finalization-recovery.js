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
assert.ok(start >= 0 && end > start, '必须定位报告去重和场次收尾实现');
const implementation = source.slice(source.indexOf('function persistSessionCheckpoint('),
  source.indexOf('function scheduleEndedReportRetry()')) + source.slice(start, end);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-finalize-recovery-'));
try {
  const sessionKey = '12345:1700000000000';
  const checkpointPath = path.join(dir, 'session-12345.json');
  const otherRoomCheckpointPath = path.join(dir, 'session-99999.json');
  fs.writeFileSync(path.join(dir, 'report-20261222120000.json'), JSON.stringify({
    id: '20261222120000', sessionKey, roomId: '12345', danmu: 42,
    usage: { calls: 3, in: 100, out: 50, cost: 0.012 }
  }));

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
    fs, path, REPORTS_DIR: dir, ROOM_ID: '12345', endedSessions: [], checkpointBlockedRooms: new Set(),
    sessionStats: null,
    sessionUsage: { calls: 0, in: 0, out: 0, cost: 0 },
    sessionCheckpointTimer: null,
    checkpointRetryController: { cancel() {}, schedule() {} },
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
    '\nthis.finalizeSessionStats = finalizeSessionStats;', sandbox);

  // 模拟报告发布前已恢复的活动检查点；报告发布后，收尾路径应负责去重。
  function loadPreviouslyRestoredSession() {
    const checkpoint = readCheckpoint(dir, '12345');
    const s = checkpoint.stats;
    sandbox.sessionStats = {
      ...s,
      userCounts: new Map(s.userCounts),
      words: new Map(s.words),
      hours: s.hours.slice()
    };
    sandbox.sessionUsage = { ...checkpoint.usage };
  }

  loadPreviouslyRestoredSession();
  assert.equal(sandbox.sessionStats.userCounts.get('viewer'), 42);
  assert.equal(sandbox.sessionUsage.calls, 3);
  const first = sandbox.finalizeSessionStats('报告发布后的收尾');
  assert.equal(first.sessionKey, sessionKey);
  assert.equal(removeAttempts, 1);
  assert.equal(fs.existsSync(checkpointPath), true, '首次清理失败时检查点必须保留');
  assert.equal(sandbox.sessionStats, null);
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 });

  // 模拟后续恢复路径已持有该检查点，而报告去重收尾再次执行。
  loadPreviouslyRestoredSession();
  const second = sandbox.finalizeSessionStats('再次收尾');
  assert.equal(second.sessionKey, sessionKey);
  assert.equal(removeAttempts, 2);
  assert.equal(fs.existsSync(checkpointPath), true, '持续清理失败时检查点必须继续保留');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 });

  loadPreviouslyRestoredSession();
  const third = sandbox.finalizeSessionStats('权限恢复后收尾');
  assert.equal(third.sessionKey, sessionKey);
  assert.equal(removeAttempts, 3);
  assert.equal(fs.existsSync(checkpointPath), false, '清理恢复后检查点应删除');
  assert.equal(fs.existsSync(otherRoomCheckpointPath), true, '清理一个房间不得删除其他房间检查点');
  assert.equal(fs.readdirSync(dir).filter(name => /^report-[\d-]+\.json$/.test(name)).length, 1);
  assert.equal(reportWrites, 0, '已存在报告不得再次发布');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 });
  assert.ok(logs.filter(entry => entry.message.includes('检查点清理失败')).length >= 2);

  console.log('✓ 已发布报告的收尾去重：连续清理失败后可重试');
  console.log('✓ 重复收尾不重复发布，AI 用量归零，其他房间检查点保留');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
