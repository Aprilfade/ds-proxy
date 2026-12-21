'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('const unbanTimers = new Map();');
const end = source.indexOf('async function unbanByRecord', start);
assert.ok(start >= 0 && end > start, '找不到解禁幂等协调器');

const cleared = [];
const sandbox = { Map, Set, clearTimeout: timer => cleared.push(timer) };
const guard = new vm.Script(source.slice(start, end) +
  '\n;({ unbanTimers, beginUnban, finishUnban, unbanInFlight, unbanCompleted })')
  .runInNewContext(sandbox);

const timer = { id: 'timer-1' };
guard.unbanTimers.set('record-1', timer);
assert.equal(guard.beginUnban('record-1'), true, '首次解禁应取得执行权');
assert.deepEqual(cleared, [timer], '手动/自动解禁开始时必须取消该记录的待执行计时器');
assert.equal(guard.unbanTimers.has('record-1'), false, '已领取的解禁不得保留旧计时器');
assert.equal(guard.beginUnban('record-1'), false, '并发重复调用不得再次取得执行权');
guard.finishUnban('record-1', true);
assert.equal(guard.unbanInFlight.has('record-1'), false, '完成后应释放进行中锁');
assert.equal(guard.unbanCompleted.has('record-1'), true, '成功记录应进入去重集合');
assert.equal(guard.beginUnban('record-1'), false, '已成功解禁不得再次执行');
assert.equal(guard.beginUnban('record-2'), true, '不同禁言记录应独立执行');
guard.finishUnban('record-2', false);
assert.equal(guard.beginUnban('record-2'), true, '失败记录不得误标记为成功，允许后续重试');

const fnStart = source.indexOf('async function unbanByRecord');
const fnEnd = source.indexOf('async function scheduleUnban', fnStart);
const body = source.slice(fnStart, fnEnd);
assert.match(body, /if \(!beginUnban\(item\.recordId\)\)/, '自动/手动入口必须共用记录级互斥');
assert.match(body, /finishUnban\(item\.recordId, succeeded\)/, '请求结束必须释放锁并记录成功状态');
assert.match(body, /unbanTimers\.set\(key, t\)/, '自动解禁计时器必须按 recordId 管理');
assert.match(body, /unbanTimers\.get\(key\) === t/, '旧计时器回调不得删除新计时器引用');

const outcomeStart = source.indexOf('function persistUnbanOutcome');
const outcomeEnd = source.indexOf('async function unbanByRecord', outcomeStart);
assert.ok(outcomeStart >= 0 && outcomeEnd > outcomeStart, '找不到解禁结果持久化逻辑');
const pending = [{ recordId: 'record-timeout', tuid: 'uid-1', uname: '测试用户', unbanAt: 500 }];
let saves = 0;
const armed = [];
const outcome = new vm.Script(source.slice(outcomeStart, outcomeEnd) +
  '\n;({ persistUnbanOutcome })')
  .runInNewContext({
    pendingUnbans: pending,
    savePendingUnbans: () => { saves++; },
    armUnban: item => armed.push({ ...item }),
    pushLog: () => {},
    Date
  });
const uncertain = { ...pending[0] };
assert.equal(outcome.persistUnbanOutcome(uncertain, false, 1000), false, '不确定结果不能标记成功');
assert.equal(pending.length, 1, '超时/失败后必须保留持久化解禁记录');
assert.equal(pending[0].retryCount, 1, '首次失败应记录重试次数');
assert.equal(pending[0].unbanAt, 31000, '首次失败应安排 30 秒后重试');
assert.equal(armed.length, 1, '失败后必须重新挂载自动重试计时器');
outcome.persistUnbanOutcome(uncertain, false, 31000);
assert.equal(pending[0].retryCount, 2, '连续失败应累计重试次数');
assert.equal(pending[0].unbanAt, 91000, '第二次失败应退避到 60 秒后');
assert.equal(outcome.persistUnbanOutcome(uncertain, true, 91000), true, '确认成功后应完成记录');
assert.equal(pending.length, 0, '只有确认成功后才能删除待解禁记录');
assert.ok(saves >= 3, '每次结果都必须持久化');
const unbanBody = source.slice(source.indexOf('async function unbanByRecord'), source.indexOf('async function scheduleUnban'));
assert.match(unbanBody, /persistUnbanOutcome\(item, succeeded\)/, '解禁流程必须按请求结果持久化或重试');
assert.doesNotMatch(unbanBody, /pendingUnbans = pendingUnbans\.filter/, '解禁失败时不得无条件删除待处理记录');

const atomicStart = source.indexOf('function writeFileAtomically');
const atomicEnd = source.indexOf('function savePendingUnbans', atomicStart);
assert.ok(atomicStart >= 0 && atomicEnd > atomicStart, '找不到解禁状态原子写入函数');
const os = require('node:os');
const atomicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-unban-atomic-'));
const atomicTarget = path.join(atomicDir, 'bans.json');
const atomicCode = source.slice(atomicStart, atomicEnd);
const atomicWrite = new vm.Script(atomicCode + '\\n;({ writeFileAtomically })')
  .runInNewContext({ fs, path, crypto: require('node:crypto'), process });
try {
  fs.writeFileSync(atomicTarget, 'old-state', 'utf8');
  atomicWrite.writeFileAtomically(atomicTarget, 'new-state');
  assert.equal(fs.readFileSync(atomicTarget, 'utf8'), 'new-state', '成功时应原子替换旧状态');
  assert.deepEqual(fs.readdirSync(atomicDir), ['bans.json'], '成功后不应遗留临时文件');

  const renameFailureFs = {
    writeFileSync: fs.writeFileSync.bind(fs),
    renameSync: () => { throw new Error('simulated rename failure'); },
    unlinkSync: fs.unlinkSync.bind(fs)
  };
  const renameFailureWrite = new vm.Script(atomicCode + '\\n;({ writeFileAtomically })')
    .runInNewContext({ fs: renameFailureFs, path, crypto: require('node:crypto'), process });
  assert.throws(() => renameFailureWrite.writeFileAtomically(atomicTarget, 'must-not-replace'),
    /simulated rename failure/, '替换失败应向调用方报告错误');
  assert.equal(fs.readFileSync(atomicTarget, 'utf8'), 'new-state', '替换失败必须保留原状态文件');
  assert.deepEqual(fs.readdirSync(atomicDir), ['bans.json'], '替换失败后必须清理临时文件');

  const writeFailureFs = {
    writeFileSync: () => { throw new Error('simulated write failure'); },
    renameSync: fs.renameSync.bind(fs),
    unlinkSync: fs.unlinkSync.bind(fs)
  };
  const writeFailure = new vm.Script(atomicCode + '\\n;({ writeFileAtomically })')
    .runInNewContext({ fs: writeFailureFs, path, crypto: require('node:crypto'), process });
  assert.throws(() => writeFailure.writeFileAtomically(atomicTarget, 'must-not-write'),
    /simulated write failure/, '临时文件写入失败应向调用方报告错误');
  assert.equal(fs.readFileSync(atomicTarget, 'utf8'), 'new-state', '临时写入失败必须保留原状态文件');
  assert.deepEqual(fs.readdirSync(atomicDir), ['bans.json'], '写入失败后不应遗留临时文件');

  const saveStart = source.indexOf('function savePendingUnbans');
  const saveEnd = source.indexOf('async function fetchSilentPage', saveStart);
  assert.match(source.slice(saveStart, saveEnd), /writeFileAtomically\\(BAN_STATE_FILE/,
    '待解禁状态保存必须使用原子写入');
} finally {
  fs.rmSync(atomicDir, { recursive: true, force: true });
}

console.log('✓ 解禁状态持久化：原子替换、写入/替换失败保留旧文件并清理临时文件通过');
console.log('✓ 解禁幂等：手动触发取消计时器、并发互斥、成功去重、失败可重试通过');
