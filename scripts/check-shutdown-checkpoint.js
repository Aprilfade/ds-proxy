'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { persistCheckpointWithRetry } = require('../shutdown-checkpoint');

(async () => {
  const waits = [];
  let attempts = 0;
  const ok = await persistCheckpointWithRetry(() => ++attempts >= 3, {
    maxAttempts: 4, delaysMs: [10, 20, 30], wait: async ms => { waits.push(ms); }
  });
  assert.equal(ok, true);
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [10, 20]);

  let failedAttempts = 0;
  const failedWaits = [];
  const failed = await persistCheckpointWithRetry(() => { failedAttempts++; return false; }, {
    maxAttempts: 3, delaysMs: [5, 10], wait: async ms => { failedWaits.push(ms); }
  });
  assert.equal(failed, false);
  assert.equal(failedAttempts, 3);
  assert.deepEqual(failedWaits, [5, 10]);

  let thrownAttempts = 0;
  assert.equal(await persistCheckpointWithRetry(() => {
    thrownAttempts++;
    if (thrownAttempts === 1) throw new Error('temporary disk error');
    return true;
  }, { maxAttempts: 2, delaysMs: [1], wait: async () => {} }), true);
  assert.equal(thrownAttempts, 2);

  const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
  const start = source.indexOf('function shutdown(signal)');
  const end = source.indexOf("process.on('SIGINT'", start);
  const shutdown = source.slice(start, end);
  assert.match(shutdown, /checkpointRetryController\.cancel\(\)/);
  assert.match(shutdown, /if \\(shutdownPromise\\) return shutdownPromise/, '重复 SIGINT/SIGTERM 必须复用同一个退出 Promise');
  assert.ok(shutdown.indexOf('wsState.enabled = false') < shutdown.indexOf('await persistCheckpointWithRetry'), '最终保存前必须先停止接收新场次事件');
  assert.ok(shutdown.indexOf('socketSeq++') < shutdown.indexOf('await persistCheckpointWithRetry'), '最终保存前必须使旧连接事件失效');
  assert.match(shutdown, /await persistCheckpointWithRetry\(/);
  assert.match(shutdown, /maxAttempts: 4/);
  assert.match(shutdown, /if \(!checkpointSaved\)[\s\S]*?process\.exitCode = 1/);
  console.log('✓ 优雅退出检查点：有限重试、退避、异常恢复与失败状态均通过');
})().catch(error => { console.error(error); process.exitCode = 1; });
