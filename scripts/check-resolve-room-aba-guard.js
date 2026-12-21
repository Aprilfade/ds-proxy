'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('async function resolveRoom()');
const end = source.indexOf('// 登录态 cookie', start);
assert.ok(start >= 0 && end > start, '必须定位 resolveRoom 实现');
const resolveRoomSource = source.slice(start, end).trim();
const helperStart = source.indexOf('function isCurrentRoomResolution(');
const helperEnd = source.indexOf('\n}', helperStart) + 2;
assert.ok(helperStart >= 0 && helperEnd > helperStart,
  '必须定义 resolveRoom 的房间代次校验函数');
const helperSource = source.slice(helperStart, helperEnd);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createHarness(roomId, generation) {
  const pending = deferred();
  const context = {
    ROOM_ID: roomId,
    roomGeneration: generation,
    shutdownRequested: false,
    BILI_UA: 'test-agent',
    wsState: { realRoomId: 'unchanged', liveStatus: -1, anchorUid: 'unchanged', roomTitle: 'unchanged' },
    ensureBuvid: async () => '',
    fetch: async () => pending.promise
  };
  vm.createContext(context);
  const guard = new vm.Script('(' + helperSource + ')').runInContext(context);
  context.isCurrentRoomResolution = guard;
  const resolveRoom = new vm.Script('(' + resolveRoomSource + ')').runInContext(context);
  return { context, pending, resolveRoom };
}

async function respond(harness, roomId, data = {}) {
  harness.pending.resolve({
    json: async () => ({
      code: 0,
      data: {
        room_id: Number(roomId),
        live_status: 1,
        uid: 42,
        title: 'room-' + roomId,
        ...data
      }
    })
  });
  return harness.resolvePromise;
}

async function complete(harness, promise, roomId) {
  harness.pending.resolve({
    json: async () => ({
      code: 0,
      data: { room_id: Number(roomId), live_status: 1, uid: 42, title: 'room-' + roomId }
    })
  });
  return promise;
}

(async () => {
  // A→B→A：第一次 A 的延迟响应不能覆盖第二次 A 的状态。
  const aba = createHarness('100', 1);
  const staleA = aba.resolveRoom();
  aba.context.ROOM_ID = '200';
  aba.context.roomGeneration = 2;
  aba.context.ROOM_ID = '100';
  aba.context.roomGeneration = 3;
  await complete(aba, staleA, '100');
  assert.deepEqual(
    [aba.context.wsState.realRoomId, aba.context.wsState.liveStatus, aba.context.wsState.anchorUid, aba.context.wsState.roomTitle],
    ['unchanged', -1, 'unchanged', 'unchanged'],
    'A→B→A 后第一次 A 的旧响应不得写入状态'
  );

  // 当前代次的 A 响应应正常写入。
  const currentA = createHarness('100', 3);
  const currentPromise = currentA.resolveRoom();
  await complete(currentA, currentPromise, '100');
  assert.deepEqual(
    [currentA.context.wsState.realRoomId, currentA.context.wsState.liveStatus, currentA.context.wsState.anchorUid, currentA.context.wsState.roomTitle],
    ['100', 1, '42', 'room-100'],
    '当前房间的有效响应应正常写入状态'
  );

  // 普通 A→B 切换后，A 的旧响应不得写入。
  const ordinary = createHarness('100', 4);
  const staleOrdinary = ordinary.resolveRoom();
  ordinary.context.ROOM_ID = '200';
  ordinary.context.roomGeneration = 5;
  await complete(ordinary, staleOrdinary, '100');
  assert.equal(ordinary.context.wsState.realRoomId, 'unchanged',
    '普通切房后旧响应不得写入状态');

  // 退出后即使房间号与代次未变，也不得写入。
  const shutdown = createHarness('300', 6);
  const afterShutdown = shutdown.resolveRoom();
  shutdown.context.shutdownRequested = true;
  await complete(shutdown, afterShutdown, '300');
  assert.equal(shutdown.context.wsState.realRoomId, 'unchanged',
    'shutdown 后响应不得写入状态');

  console.log('✓ resolveRoom：真实延迟响应 A→B→A ABA 隔离通过');
  console.log('✓ resolveRoom：当前房间成功、普通切房与 shutdown 场景通过');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
