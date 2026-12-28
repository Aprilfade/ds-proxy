'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createPendingUnbanPersistence } = require('../pending-unban-persistence');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const keySource = source.slice(source.indexOf('function unbanKey('), source.indexOf('function loadPendingUnbans('));
const start = source.indexOf('const unbanTimers = new Map();');
const end = source.indexOf('async function unbanByRecord', start);
assert.ok(start >= 0 && end > start, '找不到解禁幂等协调器');

const cleared = [];
const sandbox = { Map, Set, clearTimeout: timer => cleared.push(timer), createPendingUnbanPersistence };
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
assert.match(body, /const key = unbanKey\(item\);\s*if \(!beginUnban\(key\)\)/, '自动/手动入口必须共用房间与记录级互斥');
assert.match(body, /finishUnban\(key, succeeded\)/, '请求结束必须释放锁并记录成功状态');
assert.match(body, /unbanTimers\.set\(key, t\)/, '自动解禁计时器必须按 recordId 管理');
assert.match(body, /if \(unbanTimers\.get\(key\) !== t\) return;/, '旧计时器回调必须在计时器引用不匹配时直接退出');

const outcomeStart = source.indexOf('function persistUnbanOutcome');
const outcomeEnd = source.indexOf('async function unbanByRecord', outcomeStart);
assert.ok(outcomeStart >= 0 && outcomeEnd > outcomeStart, '找不到解禁结果持久化逻辑');
const pending = [{ roomId: '101', recordId: 'record-timeout', tuid: 'uid-1', uname: '测试用户', unbanAt: 500 }];
let saves = 0;
const armed = [];
const outcome = new vm.Script(keySource + source.slice(outcomeStart, outcomeEnd) +
  '\n;({ persistUnbanOutcome })')
  .runInNewContext({
    pendingUnbans: pending,
    savePendingUnbans: () => { saves++; },
    armUnban: item => armed.push({ ...item }), performance,
    pushLog: () => {},
    shutdownRequested: false,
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
const atomicEnd = source.indexOf('const pendingUnbanPersistence', atomicStart);
assert.ok(atomicStart >= 0 && atomicEnd > atomicStart, '找不到解禁状态原子写入函数');
const os = require('node:os');
const atomicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-unban-atomic-'));
const atomicTarget = path.join(atomicDir, 'bans.json');
const atomicCode = source.slice(atomicStart, atomicEnd);
const atomicWrite = new vm.Script(atomicCode + '\n;({ writeFileAtomically })')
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
  const renameFailureWrite = new vm.Script(atomicCode + '\n;({ writeFileAtomically })')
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
  const writeFailure = new vm.Script(atomicCode + '\n;({ writeFileAtomically })')
    .runInNewContext({ fs: writeFailureFs, path, crypto: require('node:crypto'), process });
  assert.throws(() => writeFailure.writeFileAtomically(atomicTarget, 'must-not-write'),
    /simulated write failure/, '临时文件写入失败应向调用方报告错误');
  assert.equal(fs.readFileSync(atomicTarget, 'utf8'), 'new-state', '临时写入失败必须保留原状态文件');
  assert.deepEqual(fs.readdirSync(atomicDir), ['bans.json'], '写入失败后不应遗留临时文件');

  const saveStart = source.indexOf('function savePendingUnbans');
  const saveEnd = source.indexOf('async function fetchSilentPage', saveStart);
  assert.match(source.slice(saveStart, saveEnd), /pendingUnbanPersistence\.save\(\)/,
    '待解禁状态保存必须经过可重试持久化控制器');
  const persistenceStart = source.indexOf('const pendingUnbanPersistence =');
  const persistenceEnd = source.indexOf('function savePendingUnbans', persistenceStart);
  assert.ok(persistenceStart >= 0 && persistenceEnd > persistenceStart, '必须定义待解禁持久化控制器');
  assert.match(source.slice(persistenceStart, persistenceEnd), /write:\s*\(\)\s*=>\s*writeFileAtomically\(BAN_STATE_FILE/,
    '持久化控制器必须将原子写盘作为实际写入操作');
} finally {
  fs.rmSync(atomicDir, { recursive: true, force: true });
}

const normalizeStart = source.indexOf('function normalizePendingUnbans');
const normalizeEnd = source.indexOf('function loadPendingUnbans', normalizeStart);
assert.ok(normalizeStart >= 0 && normalizeEnd > normalizeStart, '找不到待解禁队列规范化函数');
const normalize = new vm.Script(source.slice(normalizeStart, normalizeEnd) +
  '\n;({ normalizePendingUnbans })')
  .runInNewContext({ Map, Date }).normalizePendingUnbans;
const restored = normalize([
  { recordId: 1001, tuid: 7, uname: '旧昵称', unbanAt: 9000, retryCount: 1, roomId: '10' },
  { recordId: '1001', tuid: '7', uname: '新昵称', unbanAt: 8000, retryCount: 3, roomId: '10' },
  { recordId: '1002', tuid: '7', uname: '另一条禁言', unbanAt: 12000, retryCount: 0 },
  { recordId: '1001', tuid: '7', uname: '另一房间', unbanAt: 7000, retryCount: 4, roomId: '11' },
  { recordId: '', tuid: '8', unbanAt: 10000 },
  { recordId: '1003', tuid: '', unbanAt: 10000 },
  null,
  ['invalid']
], 5000, 3600000);
assert.equal(restored.length, 3, '仅合并同房同记录，不能按 uid 去重或跨房合并');
assert.equal(restored[2].roomId, '11');
assert.equal(restored[2].unbanAt, 7000);
assert.equal(restored[0].recordId, '1001', 'recordId 应规范化为字符串');
assert.equal(restored[0].tuid, '7', 'tuid 应规范化为字符串');
assert.equal(restored[0].unbanAt, 8000, '重复记录应保留最早的解禁时间');
assert.equal(restored[0].retryCount, 3, '重复记录应保留最高重试次数');
assert.equal(restored[0].uname, '旧昵称', '优先保留已有非空昵称');
assert.equal(restored[1].recordId, '1002', '同一 uid 的不同 recordId 必须独立保留');
const fallback = normalize([{ roomId: '10', recordId: '1004', tuid: '9', unbanAt: 'invalid', retryCount: -2 }], 5000, 60000);
assert.equal(fallback[0].unbanAt, 65000, '无效解禁时间应使用明确的兼容默认值');
assert.equal(fallback[0].retryCount, 0, '负数重试次数应归零');
const normalizeLoadStart = source.indexOf('function loadPendingUnbans');
const normalizeLoadEnd = source.indexOf('function writeFileAtomically', normalizeLoadStart);
assert.match(source.slice(normalizeLoadStart, normalizeLoadEnd), /normalizePendingUnbans\(arr\)/,
  '启动恢复必须使用队列规范化函数');

console.log('✓ 启动恢复：待解禁记录字段校验、recordId 去重、最早到期与最高重试次数保留通过');
console.log('✓ 解禁状态持久化：原子替换、写入/替换失败保留旧文件并清理临时文件通过');
console.log('✓ 解禁幂等：手动触发取消计时器、并发互斥、成功去重、失败可重试通过');
const timerConstant = source.match(/const MAX_UNBAN_TIMER_DELAY_MS = [\d_]+;\s*/);
const timerMap = source.match(/const unbanTimers = new Map\(\);\s*/);
const armStart = source.indexOf('function armUnban(item)');
const armEnd = source.indexOf('\n}\n', armStart) + 3;
assert.ok(timerConstant && timerMap && armStart >= 0 && armEnd > armStart,
  '找不到解禁定时器调度实现');
let fakeNow = 1000;
const fakeTimers = [];
const clearedFakeTimers = [];
const firedUnbans = [];
const timerHarnessSource = timerConstant[0] + timerMap[0] + source.slice(armStart, armEnd);
const timerHarness = new vm.Script(keySource + timerHarnessSource +
  '\n;({ armUnban, unbanTimers, MAX_UNBAN_TIMER_DELAY_MS })')
  .runInNewContext({
    Map, Set,
    Date: { now: () => fakeNow }, performance: { now: () => fakeNow },
    setTimeout: (callback, delay) => {
      const timer = { callback, delay, unref() {} };
      fakeTimers.push(timer);
      return timer;
    },
    clearTimeout: timer => clearedFakeTimers.push(timer),
    unbanByRecord: item => { firedUnbans.push(item); },
    pushLog: () => {}
  });
const longDelayItem = { roomId: '101', recordId: 'long-delay', unbanAt: fakeNow + 2_147_483_647 + 5000 };
timerHarness.armUnban(longDelayItem);
assert.equal(fakeTimers[0].delay, timerHarness.MAX_UNBAN_TIMER_DELAY_MS,
  '超长解禁时间必须将单次 setTimeout 延迟限制在 Node.js 安全上限');
fakeNow += timerHarness.MAX_UNBAN_TIMER_DELAY_MS;
fakeTimers[0].callback();
assert.equal(firedUnbans.length, 0, '第一个时间片结束时不能提前解禁');
assert.equal(fakeTimers[1].delay, 5000, '第一个时间片结束后应重新挂载剩余延迟');
fakeNow += 5000;
fakeTimers[1].callback();
assert.deepEqual(firedUnbans.map(x => x.recordId), ['long-delay'],
  '到达目标时间后应且仅应触发一次解禁');

const staleItem = { roomId: '101', recordId: 'replace-timer', unbanAt: fakeNow + 1000 };
timerHarness.armUnban(staleItem);
const staleTimer = fakeTimers[2];
timerHarness.armUnban({ ...staleItem, unbanAt: fakeNow + 2000 });
const replacementTimer = fakeTimers[3];
assert.ok(clearedFakeTimers.includes(staleTimer), '替换计时器时应清理旧计时器');
staleTimer.callback();
assert.equal(firedUnbans.length, 1, '旧回调即使已进入事件队列也不得提前触发解禁');
assert.equal(timerHarness.unbanTimers.get(JSON.stringify(['101', 'replace-timer'])), replacementTimer,
  '旧回调不得删除新计时器引用');
fakeNow += 2000;
replacementTimer.callback();
assert.deepEqual(firedUnbans.map(x => x.recordId), ['long-delay', 'replace-timer'],
  '新计时器到期后应正常触发解禁');

console.log('✓ 解禁定时器：超长延迟分段等待、到期触发及旧回调失效通过');

const upsertStart = source.indexOf('function upsertPendingUnban');
const upsertEnd = source.indexOf('async function scheduleUnban', upsertStart);
assert.ok(upsertStart >= 0 && upsertEnd > upsertStart, '找不到按 recordId 更新待解禁任务的函数');
const upsert = new vm.Script(keySource + source.slice(upsertStart, upsertEnd) +
  '\n;({ upsertPendingUnban })')
  .runInNewContext({});
const sameUserPending = [
  { roomId: '101', recordId: 'record-old', tuid: 'uid-7', uname: '测试用户', unbanAt: 1000 },
];
upsert.upsertPendingUnban(sameUserPending, {
  roomId: '101', recordId: 'record-new', tuid: 'uid-7', uname: '测试用户', unbanAt: 2000
});
assert.equal(sameUserPending.length, 2, '同一 uid 的不同 recordId 必须同时保留');
assert.deepEqual(sameUserPending.map(item => item.recordId), ['record-old', 'record-new'],
  '新增禁言记录不得删除同一用户已有的待解禁任务');
const updatedRecord = upsert.upsertPendingUnban(sameUserPending, {
  roomId: '101', recordId: 'record-new', tuid: 'uid-7', uname: '测试用户', unbanAt: 3000
});
assert.equal(sameUserPending.length, 2, '同一 recordId 更新不得产生重复任务');
assert.equal(updatedRecord.unbanAt, 3000, '同一 recordId 应更新为最新的解禁时间');
const scheduleStart = source.indexOf('async function scheduleUnban');
const scheduleEnd = source.indexOf('function restoreUnbans', scheduleStart);
const scheduleBody = source.slice(scheduleStart, scheduleEnd);
assert.match(scheduleBody, /upsertPendingUnban\(pendingUnbans/,
  '新禁言应按 recordId 写入待解禁队列');
assert.doesNotMatch(scheduleBody, /pendingUnbans\s*=\s*pendingUnbans\.filter\(x\s*=>\s*String\(x\.tuid\)/,
  '安排新禁言时不得按 uid 删除其他 recordId 的任务');
console.log('✓ 待解禁队列：同一 uid 的不同 recordId 独立保留，同一 recordId 更新不重复通过');

const latestStart = source.indexOf('function selectLatestSilentRecord');
const latestEnd = source.indexOf('async function findSilentRecord', latestStart);
assert.ok(latestStart >= 0 && latestEnd > latestStart, '找不到最新禁言记录选择函数');
const selectLatestSilentRecord = new vm.Script(
  source.slice(latestStart, latestEnd) + '\n;({ selectLatestSilentRecord })'
).runInNewContext({}).selectLatestSilentRecord;
const latestRecord = selectLatestSilentRecord([
  { id: 100, tuid: 'uid-9', ctime: '2025-01-01 10:00:00' },
  { id: 200, tuid: 'uid-9', ctime: '2025-01-02 10:00:00' },
  { id: 999, tuid: 'uid-other', ctime: '2025-01-03 10:00:00' },
], 'uid-9');
assert.equal(latestRecord.id, 200, '同一 uid 多条禁言记录应选最新 ctime，而不是列表中的第一条');
const latestIdFallback = selectLatestSilentRecord([
  { id: 100, tuid: 'uid-10', ctime: '' },
  { id: 101, tuid: 'uid-10', ctime: '' },
], 'uid-10');
assert.equal(latestIdFallback.id, 101, 'ctime 缺失时应使用更大的记录 ID 作为回退');
console.log('✓ 多条禁言记录：同一 uid 优先选择最新 ctime，缺失时按 ID 回退通过');

const manualLookupStart = source.indexOf('function findPendingUnbanForManual');
const manualLookupEnd = source.indexOf('// 手动解禁：传 tuid', manualLookupStart);
assert.ok(manualLookupStart >= 0 && manualLookupEnd > manualLookupStart,
  '找不到手动解禁待处理记录精确匹配函数');
const findPendingUnbanForManual = new vm.Script(
  source.slice(manualLookupStart, manualLookupEnd) +
  '\n;({ findPendingUnbanForManual })'
).runInNewContext({}).findPendingUnbanForManual;
const sameUidPending = [
  { recordId: 'older-record', tuid: 'uid-same', uname: '旧记录' },
  { recordId: 'selected-record', tuid: 'uid-same', uname: '选中记录' },
];
assert.equal(
  findPendingUnbanForManual(sameUidPending, 'uid-same', 'selected-record').recordId,
  'selected-record',
  '同时提供 tuid 与 recordId 时必须精确匹配选中的记录，不能先命中同 uid 的旧记录'
);
assert.equal(
  findPendingUnbanForManual(sameUidPending, 'uid-same', '').recordId,
  'older-record',
  '仅提供 tuid 时保留兼容回退行为'
);
assert.equal(
  findPendingUnbanForManual(sameUidPending, 'uid-same', 'missing-record'),
  null,
  '提供了不存在的 recordId 时不得静默回退到同 uid 的其他记录'
);
console.log('✓ 手动解禁：recordId 精确匹配优先、仅 uid 回退及错误 ID 不串记录通过');

(async () => {
const unbanFunctionStart = source.indexOf('async function unbanByRecord');
const unbanFunctionEnd = source.indexOf('function armUnban', unbanFunctionStart);
assert.ok(unbanFunctionStart >= 0 && unbanFunctionEnd > unbanFunctionStart,
  '找不到完整的 unbanByRecord 实现');
const unbanFunctionSource = source.slice(unbanFunctionStart, unbanFunctionEnd);
async function runUnbanOutcomeScenario({ begin = true, responseCode = 0, throwFetch = false } = {}) {
  const finished = [];
  const persisted = [];
  const requests = [];
  const sandbox = {
    taskGeneration: () => 0, beginUnban: () => begin,
    finishUnban: (recordId, succeeded) => finished.push({ recordId, succeeded }),
    persistUnbanOutcome: (item, succeeded) => persisted.push({ recordId: item.recordId, succeeded }),
    fetchBufferWithTimeout: async (url, options) => {
      requests.push({ url, options });
      if (throwFetch) throw new Error('simulated request timeout');
      return { buffer: { code: responseCode, message: 'simulated response' } };
    },
    parseBiliJson: buffer => buffer,
    pushLog: () => {},
    enableUnbanNotice: false,
    ROOM_ID: 'test-room',
    ADMIN_BILI_JCT: 'test-csrf',
    ADMIN_SESSDATA: 'test-session',
    BILI_UA: 'test-agent',
    BILI_REQUEST_TIMEOUT_MS: 1000,
    URLSearchParams
  };
  const unbanByRecord = new vm.Script(keySource + unbanFunctionSource + '\n;({ unbanByRecord })')
    .runInNewContext(sandbox).unbanByRecord;
  const result = await unbanByRecord({
    roomId: '101',
    recordId: 'record-manual-1',
    tuid: 'uid-1',
    uname: '本地测试用户'
  }, 'manual');
  return { result, finished, persisted, requests };
}
const successfulManualUnban = await runUnbanOutcomeScenario({ responseCode: 0 });
assert.equal(successfulManualUnban.result, true,
  'B站明确返回 code=0 时 unbanByRecord 必须返回 true');
assert.deepEqual(successfulManualUnban.finished, [
  { recordId: JSON.stringify(['101', 'record-manual-1']), succeeded: true }
]);
assert.deepEqual(successfulManualUnban.persisted, [
  { recordId: 'record-manual-1', succeeded: true }
]);
assert.equal(successfulManualUnban.requests.length, 1);
const failedManualUnban = await runUnbanOutcomeScenario({ responseCode: -1 });
assert.equal(failedManualUnban.result, false,
  'B站明确返回失败码时 unbanByRecord 必须返回 false');
assert.deepEqual(failedManualUnban.finished, [
  { recordId: JSON.stringify(['101', 'record-manual-1']), succeeded: false }
]);
assert.deepEqual(failedManualUnban.persisted, [
  { recordId: 'record-manual-1', succeeded: false }
]);
const timedOutManualUnban = await runUnbanOutcomeScenario({ throwFetch: true });
assert.equal(timedOutManualUnban.result, false,
  '请求超时/异常时 unbanByRecord 必须返回 false');
assert.deepEqual(timedOutManualUnban.persisted, [
  { recordId: 'record-manual-1', succeeded: false }
]);
const duplicateManualUnban = await runUnbanOutcomeScenario({ begin: false });
assert.equal(duplicateManualUnban.result, false,
  '已在执行或已完成的重复请求不得被报告为本次解禁成功');
assert.equal(duplicateManualUnban.requests.length, 0,
  '重复请求不得再次调用 B站解禁接口');
assert.equal(duplicateManualUnban.persisted.length, 0,
  '未取得执行权时不得重复写入解禁结果');

const manualRouteStart = source.indexOf("app.post('/api/unban'");
const manualRouteEnd = source.indexOf("// 测试禁言：", manualRouteStart);
assert.ok(manualRouteStart >= 0 && manualRouteEnd > manualRouteStart,
  '找不到手动解禁 API 路由');
const manualRouteSource = source.slice(manualRouteStart, manualRouteEnd);
assert.match(manualRouteSource,
  /const succeeded = await unbanByRecord\([\s\S]*?if \(!succeeded\) \{\s*return res\.status\(502\)\.json\(\{ ok: false/,
  '手动解禁 API 必须把失败/未确认结果作为非 2xx 返回');
assert.match(manualRouteSource,
  /if \(!succeeded\)[\s\S]*?res\.json\(\{ ok: true, recordId: id/,
  '手动解禁 API 只有确认成功后才能返回 ok=true');
console.log('✓ 手动解禁结果：成功返回 true，失败/超时/重复请求返回 false，API 不再误报成功');



const inspectStart = source.indexOf('async function inspectSilentRecordById');
const inspectEnd = source.indexOf('const MAX_UNBAN_TIMER_DELAY_MS', inspectStart);
assert.ok(inspectStart >= 0 && inspectEnd > inspectStart,
  '找不到完整禁言列表核验函数');
const inspectSource = source.slice(inspectStart, inspectEnd);
async function inspectWithPages(pages, failureAt = 0) {
  const calls = [];
  const inspect = new vm.Script(keySource + inspectSource + '\n;({ inspectSilentRecordById })')
    .runInNewContext({
      fetchSilentPage: async (pageNo, roomId) => {
        assert.equal(roomId, '101');
        calls.push(pageNo);
        if (pageNo === failureAt) throw new Error('simulated list timeout');
        return pages[pageNo - 1];
      }
    }).inspectSilentRecordById;
  return { result: await inspect('record-target', '101'), calls };
}
const absentRecordScan = await inspectWithPages([
  { code: 0, data: { total_page: 2, data: [{ id: 'older' }] } },
  { code: 0, data: { total_page: 2, data: [{ id: 'newer' }] } }
]);
assert.equal(absentRecordScan.result.complete, true,
  '遍历全部页面后确认 recordId 不存在，才允许判定已解禁');
assert.equal(absentRecordScan.result.record, null);
assert.deepEqual(absentRecordScan.calls, [1, 2],
  '完整核验必须遍历服务端声明的所有页面');
const foundRecordScan = await inspectWithPages([
  { code: 0, data: { total_page: 2, data: [{ id: 'record-target' }] } },
  { code: 0, data: { total_page: 2, data: [] } }
]);
assert.equal(foundRecordScan.result.complete, true);
assert.equal(foundRecordScan.result.record.id, 'record-target',
  '记录仍在禁言列表中时不得判定已解禁');
const tooManyPagesScan = await inspectWithPages([
  { code: 0, data: { total_page: 7, data: [] } }
]);
assert.equal(tooManyPagesScan.result.complete, false,
  '超过安全分页上限时不得将未查到记录误判为已解禁');
const malformedScan = await inspectWithPages([
  { code: 0, data: { total_page: 1, data: 'not-an-array' } }
]);
assert.equal(malformedScan.result.complete, false,
  '响应结构不完整时不得判定记录不存在');
const failedPageScan = await inspectWithPages([
  { code: 0, data: { total_page: 2, data: [] } },
  { code: -1, message: 'list failed', data: { total_page: 2, data: [] } }
]);
assert.equal(failedPageScan.result.complete, false,
  '任一分页失败时不得判定记录不存在');
console.log('✓ 解禁状态核验：完整分页确认缺失、保留记录、超页/坏响应/请求失败均安全通过');

const retryFunctionStart = source.indexOf('async function unbanByRecord');
const retryFunctionEnd = source.indexOf('function armUnban', retryFunctionStart);
const retryFunctionSource = source.slice(retryFunctionStart, retryFunctionEnd);
async function runReconciledRetry(status) {
  const requests = [];
  const inspections = [];
  const persisted = [];
  const finished = [];
  const sandbox = {
    taskGeneration: () => 0, beginUnban: () => true,
    pendingUnbanPersistence: { pending: false },
    pushLog: () => {},
    inspectSilentRecordById: async (recordId, roomId) => {
      inspections.push([recordId, roomId]);
      return requests.length ? { complete: true, record: null } : status;
    },
    finishUnban: (recordId, succeeded) => finished.push({ recordId, succeeded }),
    persistUnbanOutcome: (item, succeeded) => persisted.push({ recordId: item.recordId, succeeded }),
    fetchBufferWithTimeout: async () => {
      requests.push('POST');
      return { buffer: { code: 0 } };
    },
    parseBiliJson: value => value,
    URLSearchParams,
    ROOM_ID: 'test-room',
    ADMIN_BILI_JCT: 'test-csrf',
    ADMIN_SESSDATA: 'test-session',
    BILI_UA: 'test-agent',
    BILI_REQUEST_TIMEOUT_MS: 1000,
    enableUnbanNotice: false
  };
  const unbanByRecord = new vm.Script(keySource + retryFunctionSource + '\n;({ unbanByRecord })')
    .runInNewContext(sandbox).unbanByRecord;
  const result = await unbanByRecord({
    roomId: '101', recordId: 'record-target', tuid: 'uid-1', uname: '测试用户', retryCount: 1
  }, 'auto');
  return { result, requests, persisted, finished, inspections };
}
const reconciled = await runReconciledRetry({ complete: true, record: null });
assert.equal(reconciled.result, true,
  '完整列表确认记录已不存在时，重试应按已解禁完成');
assert.deepEqual(reconciled.requests, [],
  '已确认记录不存在时不得再发送重复解禁 POST');
assert.deepEqual(reconciled.persisted, [
  { recordId: 'record-target', succeeded: true }
], '已核实完成后必须清除原待解禁记录');
const stillBanned = await runReconciledRetry({ complete: true, record: { id: 'record-target' } });
assert.equal(stillBanned.result, true);
assert.deepEqual(stillBanned.requests, ['POST'],
  '记录仍在禁言列表中时应继续对同一 recordId 执行解禁');
assert.deepEqual(stillBanned.inspections, [['record-target', '101'], ['record-target', '101']],
  '重试前后须核查同一房间的原记录');
const uncertainStatus = await runReconciledRetry({ complete: false, record: null, reason: 'page cap' });
assert.equal(uncertainStatus.result, false);
assert.deepEqual(uncertainStatus.requests, [], '列表核验不完整时暂不重复解除');
assert.deepEqual(uncertainStatus.persisted, [{ recordId: 'record-target', succeeded: false }]);
console.log('✓ 不确定解禁重试：已消失时跳过重复 POST，仍在时解除并复核，状态不完整时保留重试');


const shutdownStart = source.indexOf('function cancelScheduledUnbansOnShutdown');
const shutdownEnd = source.indexOf('function persistUnbanOutcome', shutdownStart);
assert.ok(shutdownStart >= 0 && shutdownEnd > shutdownStart,
  '找不到解禁退出协调函数');
const scheduledTimerMap = new Map([['record-a', { id: 'a' }], ['record-b', { id: 'b' }]]);
const cancelledTimers = [];
const shutdownLogs = [];
const shutdownFns = new vm.Script(source.slice(shutdownStart, shutdownEnd) +
  '\n;({ cancelScheduledUnbansOnShutdown, waitForUnbansInFlightOnShutdown })')
  .runInNewContext({
    unbanTimers: scheduledTimerMap, performance,
    unbanInFlight: new Set(),
    clearTimeout: timer => cancelledTimers.push(timer),
    logAdminQueue: (type, message) => shutdownLogs.push(message),
    pushLog: (type, message) => shutdownLogs.push(message),
    BILI_REQUEST_TIMEOUT_MS: 1000,
    Date,
    sleep: async () => {}
  });
assert.equal(shutdownFns.cancelScheduledUnbansOnShutdown(), 2,
  '退出时应取消所有尚未触发的自动解禁定时器');
assert.equal(scheduledTimerMap.size, 0,
  '退出后不应残留自动解禁定时器引用');
assert.equal(cancelledTimers.length, 2,
  '每个已挂载的定时器都必须 clearTimeout');
assert.ok(shutdownLogs.some(line => line.includes('待处理记录保留到下次启动')),
  '取消定时器时应明确记录待解禁数据仍保留');
assert.equal(await shutdownFns.waitForUnbansInFlightOnShutdown(0), true,
  '没有进行中解禁请求时应立即通过退出等待');
const stuckWaiter = new vm.Script(source.slice(shutdownStart, shutdownEnd) +
  '\n;({ waitForUnbansInFlightOnShutdown })')
  .runInNewContext({
    unbanTimers: new Map(),
    unbanInFlight: new Set(['record-stuck']), performance,
    clearTimeout: () => {},
    pushLog: (type, message) => shutdownLogs.push(message),
    BILI_REQUEST_TIMEOUT_MS: 1000,
    Date,
    sleep: async () => {}
  });
assert.equal(await stuckWaiter.waitForUnbansInFlightOnShutdown(0), false,
  '仍有进行中请求且等待超时时必须返回未完成');
console.log('✓ 退出协调：取消未触发的解禁定时器、保留持久化任务并等待进行中请求');

const persistSourceStart = source.indexOf('function persistUnbanOutcome');
const persistSourceEnd = source.indexOf('async function unbanByRecord', persistSourceStart);
const shutdownPending = [{ roomId: '101', recordId: 'record-shutdown', tuid: 'uid-2', uname: '退出测试', retryCount: 0 }];
let shutdownSaves = 0;
let shutdownArms = 0;
const persistDuringShutdown = new vm.Script(keySource + source.slice(persistSourceStart, persistSourceEnd) +
  '\n;({ persistUnbanOutcome })')
  .runInNewContext({
    pendingUnbans: shutdownPending,
    savePendingUnbans: () => { shutdownSaves++; },
    armUnban: () => { shutdownArms++; }, performance,
    pushLog: (type, message) => shutdownLogs.push(message),
    shutdownRequested: true,
    Date,
    Math
  });
assert.equal(persistDuringShutdown.persistUnbanOutcome(shutdownPending[0], false, 1000), false);
assert.equal(shutdownPending.length, 1,
  '退出期间解禁结果未确认时必须保留待处理记录');
assert.equal(shutdownSaves, 1, '退出期间仍必须持久化新的退避时间与重试次数');
assert.equal(shutdownArms, 0,
  '退出期间不得重新挂载自动解禁定时器');
assert.ok(shutdownLogs.some(line => line.includes('供下次启动恢复')),
  '退出期间应记录下次启动恢复提示');
console.log('✓ 退出期间解禁失败：待处理状态持久化，不再启动新的后台重试定时器');

const scheduleStart = source.indexOf('async function scheduleUnban');
const scheduleEnd = source.indexOf('function restoreUnbans', scheduleStart);
const scheduleSource = source.slice(scheduleStart, scheduleEnd);
assert.match(scheduleSource, /if \(shutdownRequested\) return;/,
  '安排自动解禁必须在等待落库后检查退出状态');
assert.match(scheduleSource, /const rec = await findSilentRecord\(tuid, roomId\);\s*if \(shutdownRequested\) return;/,
  '查询禁言列表返回后、写入待解禁状态前必须再次检查退出状态');

})().catch(error => { console.error(error); process.exitCode = 1; });
