'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('async function switchRoom(newRoomId, commitSettings)');
const end = source.indexOf('\nfunction recordRoomHistory', start);
assert.ok(start >= 0 && end > start, '必须定位生产房间切换函数');
const implementation = source.slice(start, end);
const validation = implementation.indexOf("if (!id) throw new Error('房间号不能为空')");
const sameRoom = implementation.indexOf('if (id === ROOM_ID)');
const finalize = implementation.indexOf("finalizeSessionStats('换房间')");
const clearContext = implementation.indexOf('clearLiveContext(liveCtx)');
assert.ok(validation >= 0 && sameRoom > validation, '必须先校验房间号并识别相同房间');
assert.ok(finalize > sameRoom && clearContext > finalize, '结束场次和清理语境必须发生在确认有效切换之后');
const resetStats = implementation.indexOf('sessionStats = null;');
const resetUsage = implementation.indexOf('sessionUsage = createEmptySessionUsage();');
const restoreCheckpoint = implementation.indexOf('restoreSessionCheckpoint();');
assert.ok(resetStats >= 0 && resetUsage > resetStats && restoreCheckpoint > resetUsage,
  '切换房间必须先清空旧房间用量，再恢复新房间检查点');

function createSandbox() {
  const calls = { finalize: 0, clearContext: 0, logs: [] };
  const sandbox = {
    ROOM_ID: '12345',
    liveCtx: {},
    finalizeSessionStats() { calls.finalize++; },
    clearLiveContext() { calls.clearContext++; },
    pushLog(level, message) { calls.logs.push({ level, message }); }
  };
  vm.runInNewContext(implementation + '\nthis.switchRoom = switchRoom;', sandbox);
  return { sandbox, calls };
}

(async () => {
  {
    const { sandbox, calls } = createSandbox();
    await assert.rejects(sandbox.switchRoom('   '), /房间号不能为空/);
    assert.equal(calls.finalize, 0, '无效房间号不得结束当前场次');
    assert.equal(calls.clearContext, 0, '无效房间号不得清理当前语境');
    assert.equal(sandbox.ROOM_ID, '12345');
  }
  {
    const { sandbox, calls } = createSandbox();
    await sandbox.switchRoom('12345');
    assert.equal(calls.finalize, 0, '切换到当前房间不得结束当前场次');
    assert.equal(calls.clearContext, 0, '切换到当前房间不得清理当前语境');
    assert.equal(sandbox.ROOM_ID, '12345');
    assert.equal(calls.logs.length, 1, '相同房间应给出提示');
  }
  {
    const { sandbox, calls } = createSandbox();
    sandbox.finalizeSessionStats = () => {
      calls.finalize++;
      throw new Error('报告写入失败');
    };
    await assert.rejects(sandbox.switchRoom('67890'), /报告写入失败/);
    assert.equal(calls.finalize, 1);
    assert.equal(calls.clearContext, 0, '报告未能可靠收尾时不得清理旧语境');
    assert.equal(sandbox.ROOM_ID, '12345', '报告未能可靠收尾时必须保留原房间');
  }
  console.log('✓ 无效/同房请求无副作用；报告收尾失败会阻止切房并保留旧房间');
})().catch(error => { console.error(error); process.exitCode = 1; });
