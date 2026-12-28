'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { writeCheckpoint, readCheckpoint, removeCheckpoint } = require('../session-checkpoint');
const { replaceCheckpointBlock } = require('../checkpoint-room-block');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('function restoreStats(');
const end = source.indexOf('\nrestoreSessionCheckpoint();', start);
assert.ok(start >= 0 && end > start, '必须定位生产启动恢复函数');
const implementation = 'let lastSessionStart = 0;\n' + source.slice(start, end);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-startup-reconcile-'));
try {
  const roomId = '12345';
  const sessionKey = roomId + ':1700000000000';
  const snapshot = {
    version: 1, roomId, savedAt: Date.now(),
    usage: { calls: 4, in: 200, out: 80, cost: 0.02 },
    stats: {
      roomId, startAt: 1700000000000, roomTitle: 'test', anchorUid: '1',
      danmu: 50, sc: 0, scSum: 0, gift: 0, giftSum: 0, guard: 0, guardSum: 0,
      violations: 0, warns: 0, bans: 0,
      userCounts: [['viewer', 50]], words: [], hours: new Array(24).fill(0)
    }
  };
  const checkpointPath = path.join(dir, 'session-' + roomId + '.json');
  const logs = [];
  const blocked = new Set();
  let cleanupFails = true;
  const sandbox = {
    ROOM_ID: roomId,
    REPORTS_DIR: dir,
    readCheckpoint,
    removeCheckpoint(directory, id) {
      if (cleanupFails) {
        const error = new Error('simulated EACCES');
        error.code = 'EACCES';
        throw error;
      }
      return removeCheckpoint(directory, id);
    },
    findFinalizedSession(key) {
      return key === sessionKey ? { sessionKey, id: 'published-report' } : null;
    },
    checkpointBlockedRooms: blocked,
    replaceCheckpointBlock,
    sessionStats: null,
    sessionUsage: { calls: 0, in: 0, out: 0, cost: 0 },
    pushLog(level, message) { logs.push({ level, message }); }
  };

  writeCheckpoint(dir, snapshot);
  vm.runInNewContext(implementation, sandbox);
  sandbox.restoreSessionCheckpoint();

  assert.equal(sandbox.sessionStats, null, '已发布报告对应的旧检查点不能恢复成活动场次');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 },
    '旧场次 AI 用量不得带入新场次');
  assert.equal(fs.existsSync(checkpointPath), true, '清理失败时必须保留原检查点');
  assert.equal(blocked.has(roomId), true, '清理失败时必须阻止该房间检查点被覆盖');
  assert.ok(logs.some(x => x.message.includes('启动时清理残留检查点失败')));

  // 模拟权限恢复后的下一次进程启动。
  cleanupFails = false;
  blocked.clear();
  sandbox.restoreSessionCheckpoint();
  assert.equal(sandbox.sessionStats, null, '第二次启动也不能恢复已结束场次');
  assert.equal(fs.existsSync(checkpointPath), false, '权限恢复后应清理残留检查点');
  assert.equal(blocked.has(roomId), false);

  // 没有已发布报告的正常检查点仍应恢复。
  const active = { ...snapshot, stats: { ...snapshot.stats, startAt: 1700000001000 } };
  writeCheckpoint(dir, active);
  sandbox.findFinalizedSession = () => null;
  sandbox.restoreSessionCheckpoint();
  assert.equal(sandbox.sessionStats.startAt, 1700000001000, '真正未完成的场次必须正常恢复');
  assert.equal(sandbox.sessionStats.userCounts.get('viewer'), 50);
  assert.equal(sandbox.sessionUsage.calls, 4);

  console.log('✓ 启动恢复会先对账已发布报告，避免旧场次污染新场次');
  console.log('✓ 清理失败保留检查点并阻止覆盖；权限恢复后可再次清理');
  console.log('✓ 没有已发布报告的活动场次仍正常恢复');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
