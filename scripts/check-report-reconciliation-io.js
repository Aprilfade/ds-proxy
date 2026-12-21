'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
function extractFunction(name, nextName) {
  const start = source.indexOf('function ' + name + '(');
  const end = source.indexOf('\nfunction ' + nextName + '(', start);
  assert.ok(start >= 0 && end > start, '必须定位生产函数 ' + name);
  return source.slice(start, end);
}
const findSource = extractFunction('findFinalizedSession', 'finalizeSessionStats');
const restoreStart = source.indexOf('function restoreSessionCheckpoint()');
const restoreEnd = source.indexOf(String.fromCharCode(10) + 'restoreSessionCheckpoint();', restoreStart);
assert.ok(restoreStart >= 0 && restoreEnd > restoreStart, '必须定位生产启动恢复函数');
const restoreSource = source.slice(restoreStart, restoreEnd);

function createFinder(fsApi) {
  const sandbox = {
    fs: fsApi,
    path,
    REPORTS_DIR: '/isolated/reports',
    pushLog() {}
  };
  vm.runInNewContext(findSource + '\nthis.findFinalizedSession = findFinalizedSession;', sandbox);
  return sandbox.findFinalizedSession;
}

function error(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

// 报告目录不可读：不能误判为“没有已发布报告”。
{
  const finder = createFinder({
    readdirSync() { throw error('EACCES', 'directory denied'); }
  });
  assert.throws(() => finder('room:1'), e => e.code === 'EACCES');
}

// 单个正式报告不可读：不能跳过并允许重复发布。
{
  const finder = createFinder({
    readdirSync() { return ['report-20261222120000.json']; },
    readFileSync() { throw error('EIO', 'report read failed'); }
  });
  assert.throws(() => finder('room:1'), e => e.code === 'EIO');
}

// 目录或文件在扫描期间确实消失，可以安全视为不存在。
{
  const directoryMissing = createFinder({
    readdirSync() { throw error('ENOENT'); }
  });
  assert.equal(directoryMissing('room:1'), null);
  const reportRemoved = createFinder({
    readdirSync() { return ['report-20261222120000.json']; },
    readFileSync() { throw error('ENOENT'); }
  });
  assert.equal(reportRemoved('room:1'), null);
}

// 单个 JSON 损坏仍按既有策略跳过，其他报告继续扫描。
{
  const finder = createFinder({
    readdirSync() { return ['report-20261222120000.json', 'report-20261222120001.json']; },
    readFileSync(file) {
      return file.endsWith('report-20261222120000.json')
        ? '{broken'
        : JSON.stringify({ sessionKey: 'room:1', id: 'valid' });
    }
  });
  assert.equal(finder('room:1').id, 'valid');
}

// 启动对账读取故障必须进入恢复保护分支，不能恢复旧检查点。
{
  const logs = [];
  const blocked = new Set();
  const sandbox = {
    ROOM_ID: '12345',
    REPORTS_DIR: '/isolated/reports',
    readCheckpoint() {
      return {
        stats: {
          roomId: '12345', startAt: 1,
          userCounts: [['viewer', 1]], words: [], hours: new Array(24).fill(0)
        },
        usage: { calls: 9, in: 90, out: 30, cost: 0.1 }
      };
    },
    findFinalizedSession() { throw error('EACCES', 'report scan denied'); },
    checkpointBlockedRooms: blocked,
    sessionStats: null,
    sessionUsage: { calls: 0, in: 0, out: 0, cost: 0 },
    pushLog(level, message) { logs.push({ level, message }); }
  };
  vm.runInNewContext(restoreSource + '\nthis.restoreSessionCheckpoint = restoreSessionCheckpoint;', sandbox);
  sandbox.restoreSessionCheckpoint();
  assert.equal(sandbox.sessionStats, null, '报告对账失败时不得恢复活动场次');
  assert.deepEqual({ ...sandbox.sessionUsage }, { calls: 0, in: 0, out: 0, cost: 0 });
  assert.equal(blocked.has('12345'), true, '报告对账失败时必须阻止检查点覆盖');
  assert.ok(logs.some(x => x.level === 'error'));
}

console.log('✓ 报告目录/文件 I/O 故障 fail closed，避免漏检后重复发布');
console.log('✓ ENOENT 与损坏 JSON 保留安全兼容行为');
console.log('✓ 启动对账失败时阻断检查点恢复与覆盖');
