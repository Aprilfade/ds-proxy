'use strict';

// 运行实际队列、切房、拆包、重连和监听路由。只给 VM 提供内存任务和本地连接桩。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createPendingTaskDedupe } = require('../admin-pending-task-dedupe');
const { adminQueueStatus } = require('../admin-queue-observability');
const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');

function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}

function createHarness() {
  let now = 1000, route;
  const frames = [], sockets = [], timers = new Set();
  const state = {
    Buffer, Date: class extends Date { static now() { return now; } }, process: { env: {} },
    AsyncLocalStorage: require('node:async_hooks').AsyncLocalStorage,
    adminQueueStatus, createPendingTaskDedupe, ADMIN_SEND_GAP_MS: 6000,
    performance: { now: () => now }, sleep: async ms => { now += ms; },
    app: { get(url, fn) { assert.equal(url, '/api/danmu-watch'); route = fn; } },
    ROOM_ID: '10001', shutdownRequested: false, sessionCheckpointTimer: null,
    wsState: { enabled: true, realRoomId: '10001', connected: true, liveStatus: 1, reconnects: 0 },
    LISTEN_AS: 'guest', DRY_RUN: true, BAN_HOURS: 1, enableDanmuWatch: true,
    aiReplyState: {}, aiReviewStats: {}, enableAiReview: false, pendingUnbans: [],
    enableAiReplyAll: false, AI_REPLY_MIN_MEDAL: 25, enableKeywordReply: false, KEYWORD_TRIGGERS: [],
    enableScReplyQueue: false, enableScIntent: false,
    scExempt: new Map(), liveCtx: {}, clients: new Set(), feedClients: new Set(),
    broadcastSse(clients, frame) {
      if (clients === state.feedClients) return clients.forEach(client => client.write(frame));
      assert.equal(clients, state.clients);
      frames.push(frame);
    },
    reportStatus: () => ({}), checkpointRetryController: { cancel() {} }, createEmptySessionUsage: () => ({}),
    finalizeSessionStats() {}, clearLiveContext() {}, clearScExempt() {}, pauseAllFeatures() {}, resumeFeatures() {},
    featuresPaused: false, featureStateNow: () => ({}),
    restoreSessionCheckpoint() {}, saveConfig() {}, recordRoomHistory() {}, pushLog() {},
    BILI_UA: '', ensureBuvid: async () => '', AbortSignal, BILI_REQUEST_TIMEOUT_MS: 12000,
    fetch: async url => ({
      json: async () => ({ code: 0, data: { room_id: new URL(url).searchParams.get('room_id'), live_status: 1 } })
    }),
    fetchDanmuInfo: async () => ({ hosts: [{ host: 'synthetic.invalid' }] }),
    WebSocket: class { constructor() { sockets.push(this); } send() {} close() {} },
    setInterval: (fn, ms) => state.setTimeout(fn, ms),
    setTimeout(fn, ms) { const timer = { fn, ms, at: now + ms }; timers.add(timer); return timer; },
    clearTimeout: t => timers.delete(t), clearInterval: t => timers.delete(t)
  };
  const api = vm.runInNewContext([
    section('function feedRoomFrame(', 'function pushFeed('),
    section('const adminQueue = [];', 'async function drainCriticalAdminQueueOnShutdown('),
    section('let buvidCookie =', 'async function ensureBuvid('),
    section('async function resolveRoom()', '// 登录态 cookie'),
    section('function makePacket(', '// ====== SC（醒目留言）'),
    section('const dropTimes = [];', 'async function startDanmuWatch('),
    section('async function switchRoom(', 'function recordRoomHistory('),
    section("app.get('/api/danmu-watch',", '// 本地调试：DEBUG_DANMU=1'),
    '({ enqueueAdminTask, switchRoom, connectDanmuWs, makePacket, drained: () => !adminBusy && !adminQueue.length })'
  ].join('\n'), state);
  function read() {
    let data;
    route({}, { json: value => { data = JSON.parse(JSON.stringify(value)); } });
    return data;
  }
  function packet(cmd, socket = sockets.at(-1)) {
    socket.onmessage({ data: api.makePacket(cmd ? 5 : 8, JSON.stringify(cmd ? { cmd } : { code: 0 })) });
  }
  return { ...api, state, frames, timers, sockets, read, packet, tick: ms => { now += ms; } };
}

async function checkLateSocket() {
  const h = createHarness();
  const task = Promise.withResolvers();
  const preparing = Promise.withResolvers();
  const fireTimer = ms => {
    const timer = [...h.timers].find(t => t.ms === ms);
    assert.ok(timer, '缺少计时器 ' + ms);
    h.timers.delete(timer);
    h.tick(ms);
    timer.fn();
  };
  h.enqueueAdminTask('发送警告', () => task.promise);
  await h.connectDanmuWs();
  const failed = h.sockets.at(-1);
  failed.onopen();
  fireTimer(15000);
  const disconnected = h.read();
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.reconnects, 1);
  assert.equal(disconnected.adminQueue.currentRunMs, 15000);
  h.packet(null, failed);
  assert.deepEqual(h.read(), disconnected, '认证超时后的迟到成功不能让首页误报恢复');

  // 等待重连的新地址时，过期连接仍可能收到数据，此时新 socket 尚未生成。
  const fetchInfo = h.state.fetchDanmuInfo;
  h.state.fetchDanmuInfo = () => preparing.promise.then(fetchInfo);
  fireTimer(2000);
  const connecting = h.read();
  h.packet('PREPARING', failed);
  assert.deepEqual(h.read(), connecting, '旧连接不能在重连准备期间清空同场队列');
  assert.equal(h.frames.length, 0);
  preparing.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sockets.length, 2);
  h.packet();
  assert.equal(h.read().connected, true);
  assert.equal(h.read().adminQueue.currentRunMs, 17000);
  h.packet('PREPARING');
  assert.equal(h.read().adminQueue.running, false);
  assert.equal(h.frames.length, 1);
  task.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.drained(), true);
  assert.equal(h.timers.size, 0);
  console.log('✓ 认证超时后的迟到成功和重连准备期间的旧下播无效，新连接仍能正常换场');
}

async function checkLateRoom() {
  const h = createHarness();
  const oldBody = Promise.withResolvers();
  const fetch = h.state.fetch;
  h.state.fetch = async () => ({ json: () => oldBody.promise });
  const firstB = h.switchRoom('20002');
  await new Promise(resolve => setImmediate(resolve));
  h.state.fetch = fetch;
  await h.switchRoom('10001');
  await h.switchRoom('20002');
  h.packet();
  const gate = Promise.withResolvers();
  h.enqueueAdminTask('禁言', () => gate.promise);
  const current = h.read();
  assert.equal(current.realRoomId, '20002');
  assert.equal(current.liveStatus, 1);
  assert.equal(current.adminQueue.running, true);
  oldBody.resolve({ code: 0, data: { room_id: '20002', live_status: 0 } });
  await firstB;
  assert.deepEqual(h.read(), current, '同号旧请求不能把新房间标成下播');
  assert.equal(h.sockets.length, 2);
  assert.equal(h.frames.length, 3);
  assert.equal(h.timers.size, 0);
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.drained(), true);
  console.log('✓ 连续切房后旧房号再次相同，迟到的房间解析未改变直播状态、队列或连接数');
}

async function check() {
  await checkLateRoom();
  await checkLateSocket();
  const h = createHarness();
  const { state, read, packet, frames, timers, sockets } = h;
  const idle = read().adminQueue;
  const gate = Promise.withResolvers();
  const next = Promise.withResolvers();
  await h.connectDanmuWs();
  packet();
  const first = sockets.at(-1);
  h.enqueueAdminTask('禁言', () => gate.promise);
  h.enqueueAdminTask('发送警告', () => next.promise);
  h.enqueueAdminTask('AI回复', async () => {});
  h.tick(31001);
  const busy = read().adminQueue;
  assert.deepEqual(busy, {
    pendingCritical: 1, pendingInteraction: 1, oldestCriticalWaitMs: 31001,
    running: true, currentCritical: true, currentRunMs: 31001
  });
  await h.switchRoom('10001');
  state.finalizeSessionStats = () => { throw new Error('模拟报告失败'); };
  await assert.rejects(h.switchRoom('20002'), /模拟报告失败/);
  assert.deepEqual(read().adminQueue, busy);
  assert.equal(frames.length, 0);
  state.finalizeSessionStats = () => {};
  const resolved = Promise.withResolvers();
  const resolveRoom = state.resolveRoom;
  state.resolveRoom = () => resolved.promise.then(resolveRoom);
  const switching = h.switchRoom('20002');
  assert.equal(read().realRoomId, null);
  assert.deepEqual(read().adminQueue, idle, '切房等待解析时仍显示旧房间的任务');
  resolved.resolve();
  await switching;
  packet();
  assert.equal(read().realRoomId, '20002');
  assert.deepEqual(read().adminQueue, idle);
  assert.equal(h.drained(), false, '换房只切换指标范围，不能删除后台任务');
  h.enqueueAdminTask('护主警告', async () => {});
  h.tick(50);
  assert.deepEqual(read().adminQueue, { ...idle, pendingCritical: 1, oldestCriticalWaitMs: 50 });

  // 旧房的第二个任务离开等待队列后仍属于旧房。新房任务的等待时间应持续增长。
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  const pending = { ...idle, pendingCritical: 1, oldestCriticalWaitMs: 6050 };
  assert.deepEqual(read().adminQueue, pending);
  const second = sockets.at(-1);
  second.onclose({ code: 1006 });
  assert.equal(read().connected, false);
  assert.deepEqual(read().adminQueue, pending);
  assert.equal(timers.size, 1);
  const [timer] = timers;
  timers.delete(timer);
  h.tick(timer.ms);
  timer.fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(read().loginMode, 'pending');
  packet();
  packet('PREPARING', first);
  packet('PREPARING', second);
  packet('LIVE');
  assert.equal(read().connected, true);
  assert.equal(read().liveStatus, 1);
  assert.deepEqual(read().adminQueue, { ...pending, oldestCriticalWaitMs: 8050 });
  assert.equal(frames.length, 1, '同场重连、旧连接消息与重复开播不能重置队列');

  state.finalizeSessionStats = () => { throw new Error('模拟报告失败'); };
  packet('PREPARING');
  assert.equal(read().liveStatus, 0);
  assert.deepEqual(read().adminQueue, idle, '下播后仍包含上场任务');
  packet('PREPARING');
  h.enqueueAdminTask('AI回复', async () => {});
  packet('LIVE');
  assert.equal(read().liveStatus, 1);
  assert.deepEqual(read().adminQueue, idle, '开播不能沿用离线期间的任务');
  state.finalizeSessionStats = () => {};
  await h.switchRoom('10001');
  packet();
  assert.deepEqual(read().adminQueue, idle, '切回同一房号不能复用第一次的队列');
  next.reject(new Error('旧任务失败'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(read().adminQueue, idle);
  assert.equal(h.drained(), true);
  assert.equal(timers.size, 0);
  assert.deepEqual(frames, [1, 2, 3, 4].map(n => 'event: watch-reset\ndata: ' + n + '\n\n'));
  console.log('✓ 真实队列与监听路由：切房等待、旧任务转执行、同场重连、下播失败、新场、切回和排空');
}

if (require.main === module) check().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { createHarness };
