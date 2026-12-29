'use strict';

// B1 SC 有界队列离线回归。只使用合成事件，不启动服务、不调用模型、不发送弹幕。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Socket } = require('node:net');
const test = require('node:test');

// 仅限本测试进程。先用无地址、无端口的空对象自检，再加载 SC 模块。
// 即使业务捕获了异常，连接尝试仍需计入，不能只看 VM 内的模型调用数。
const blockedConnection = new Error('SC 离线回归禁止连接');
const scConnect = test.mock.method(Socket.prototype, 'connect', () => { throw blockedConnection; });
assert.throws(() => Socket.prototype.connect.call(Object.create(null)), err => err === blockedConnection);
const selfChecks = scConnect.mock.callCount();
assert.equal(selfChecks, 1);

function assertNoScConnections() {
  assert.ok(Socket.prototype.connect === scConnect, '测试进程的连接拦截已失效');
  assert.equal(scConnect.mock.callCount() - selfChecks, 0, '自检后出现连接尝试');
}

test.after(() => {
  try {
    assertNoScConnections();
  } finally {
    scConnect.mock.restore();
    scConnect.mock.resetCalls();
  }
});

const entry = path.resolve(__dirname, '..', 'proxy-fix.js');
const source = fs.readFileSync(entry, 'utf8');
const fromEntry = createRequire(entry);
const specifier = source.match(/const \{ createScReplyQueue \} = require\('(.+?)'\);/)[1];
assert.equal(specifier, './scripts/sc-reply-queue');
const { createScReplyQueue } = fromEntry(specifier);
assert.equal(fromEntry.resolve(specifier), path.join(__dirname, 'sc-reply-queue.js'));
const { createScSourceVerifier } = fromEntry('./scripts/sc-source');
const { createScReviewInbox } = fromEntry('./scripts/sc-review-inbox');
const { createHarness } = require('./check-admin-queue-boundaries');

function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}

test('按入口的 CommonJS 路径加载，运行清单和离线清单各登记一次', () => {
  const manifest = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
  assert.match(source, /^let enableScReplyQueue = DRY_RUN && STARTUP_CFG\.enableScReplyQueue === true;$/m);
  assert.equal(manifest.match(/'\.\/scripts\/sc-reply-queue'/g)?.length, 1);
  assert.equal(fromEntry('./package.json').scripts.test.split(' && ').filter(x => x === 'node scripts/check-sc-reply-queue.js').length, 1);
  assert.equal(typeof createScReplyQueue, 'function');
});

test('B4 review API is dry-run gated and room scoped', () => {
  assert.match(source, /app\.get\('\/api\/sc-review'/);
  assert.match(source, /app\.post\('\/api\/sc-review\/edit'/);
  assert.match(source, /app\.post\('\/api\/sc-review\/confirm'/);
  assert.match(source, /app\.post\('\/api\/sc-review\/skip'/);
  const confirmStart = source.indexOf("app.post('/api/sc-review/confirm'");
  const confirmEnd = source.indexOf("app.post('/api/sc-review/skip'", confirmStart);
  assert.ok(confirmStart >= 0 && confirmEnd > confirmStart);
  const confirm = source.slice(confirmStart, confirmEnd);
  assert.match(confirm, /scReviewActionAllowed\(\)/);
  assert.match(confirm, /scReviewInbox\.confirm/);
  assert.match(confirm, /queueConfirmedScReview/);
  assert.match(source, /if \(!DRY_RUN \|\| featuresPaused \|\| shutdownRequested/);
});

// 复用实际拆包、重连、切房和管理员串行队列。模型、时间、连接和存储均为内存桩。
const program = new vm.Script([
  source.match(/^let enableScReplyQueue = .*?;/m)[0],
  source.match(/^let enableScIntent = .*?;/m)[0],
  source.match(/^const FEATURE_KEYS = .*?;/m)[0],
  section('function applyFeatureState(', 'function persistFeatureState('),
  section('function cleanReplyText(', 'const ASSISTANT_REPLY_HISTORY_TTL_MS'),
  section('async function sendDanmaku(', '// 禁言（B 站的 hour'),
  section('async function autoReply(', '// ====== 关键词触发'),
  section('const scExempt = new Map();', '// 礼物 / 上舰'),
  '({ onSuperChat, autoReply, applyFeatureState, scReplyQueue, scReviewInbox, isScExempt, taskContext,',
  '   drainScReplyQueue, enabled: () => enableScReplyQueue })'
].join('\n'));
const flush = () => new Promise(resolve => setImmediate(resolve));
const event = (id, extra = {}) => ({
  cmd: 'SUPER_CHAT_MESSAGE',
  data: { id, uid: '73', message: '合成留言', price: 123000, user_info: { uname: '合成观众' }, ...extra }
});

function fixture(cfg = {}, sourceFactory = createScSourceVerifier) {
  const h = createHarness();
  const { state } = h;
  const sent = [], feed = [], logs = [], ordinary = [];
  Object.assign(state, {
    analyzeScMessage: fromEntry('./scripts/sc-intent').analyzeScMessage,
    STARTUP_CFG: cfg, createScReplyQueue, createScSourceVerifier: sourceFactory, createScReviewInbox,
    crypto: require('node:crypto'), MAX_DANMU_LENGTH: 40, selfUid: '',
    pushFeed: data => feed.push(data), isViolation: () => false, pushLog: (_, line) => logs.push(line),
    aiReplyState: { busy: false, sent: 0, lastReply: '', lastError: '' },
    fanTier: () => 'normal', quotePromptData: JSON.stringify, buildReplyContext: () => ({ lines: [] }),
    buildReplyPolicyPrompt: () => '', buildReplyContinuityHint: () => '', buildReplyIntentHint: () => '',
    shouldSearchReply: () => false, liveCtxLine: () => '', AI_PERSONA: '', isRepeatReply: () => false,
    callDeepSeekText: async () => { throw Error('不应调用外部模型'); },
    sendReplyChunks: text => h.enqueueAdminTask('AI回复', () => ordinary.push(text))
  });
  const api = program.runInContext(state);
  const drySend = state.sendDanmaku;
  state.sendDanmaku = async (text, uid, label) => {
    assert.equal(state.DRY_RUN, true);
    sent.push({ label, text, at: state.Date.now(), ...api.taskContext() });
    return drySend(text, uid, label);
  };
  function fire(ms) {
    const timer = [...h.timers].find(timer => timer.ms === ms);
    assert.ok(timer, '缺少模拟定时器 ' + ms);
    h.timers.delete(timer);
    h.tick(timer.ms);
    timer.fn();
  }
  function packet(data, socket = h.sockets.at(-1)) {
    socket.onmessage({ data: h.makePacket(5, JSON.stringify(data)) });
  }
  return { ...h, ...api, sent, feed, logs, ordinary, fire, sc: api.onSuperChat, packetSc: packet,
    labels: () => sent.map(s => s.label), toggle: value => api.applyFeatureState({ enableScReplyQueue: value }) };
}

const enabled = { enableScReplyQueue: true };
const pair = ['SC回答', 'SC感谢'];

test('旧配置默认关闭，忙时只感谢。手动回退不改变原有展示和本场豁免', async () => {
  for (const cfg of [{}, { enableScReplyQueue: 'true' }, enabled]) {
    const h = fixture(cfg);
    if (cfg === enabled) h.toggle(false);
    assert.equal(h.enabled(), false);
    h.state.aiReplyState.busy = true;
    h.sc(event('old'));
    await flush();
    assert.equal(h.scReplyQueue.size, 0);
    assert.equal(h.feed.length, 1);
    assert.equal(h.isScExempt('73'), true);
    assert.deepEqual(h.labels(), ['SC感谢']);
    assert.equal(h.state.aiReplyState.busy, true);
  }
});

test('真实普通回复占用 AI，重复 SC 等待一次，释放后自动回答并感谢，不丢普通回复', async () => {
  const h = fixture();
  h.toggle(true);
  const gate = Promise.withResolvers();
  let calls = 0;
  h.state.callDeepSeekText = async () => { calls++; return gate.promise; };
  const pending = h.autoReply('71', '合成', '普通消息');
  assert.equal(h.state.aiReplyState.busy, true);
  h.sc(event('a'));
  h.sc(event('a'));
  assert.equal(h.scReplyQueue.size, 1);
  assert.deepEqual(h.sent, []);
  gate.resolve({ text: '普通回答' });
  await pending;
  await flush();
  h.sc(event('a'));
  assert.equal(h.feed.length, 1);
  assert.equal(h.scReplyQueue.size, 0);
  assert.equal(h.state.aiReplyState.busy, false);
  assert.deepEqual(h.ordinary, ['普通回答']);
  assert.deepEqual(h.labels(), pair);
  assert.equal(h.sent[1].at - h.sent[0].at, 6000);
  assert.equal(h.state.aiReplyState.sent, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(calls, 1);
  assert.ok(!/合成观众|合成留言|123|解析异常/.test(h.logs.join(' ')));
});

test('B4 事件标识超限或含控制字符时拒收，不返回同前缀事件的稿件', () => {
  const context = { roomId: '101', generation: 1 };
  const prefix = 'x'.repeat(128);
  const q = createScReplyQueue({ limit: 2, dedupeMax: 2 });
  const inbox = createScReviewInbox({ limit: 2 });
  const first = { ...context, eventId: prefix, prompt: '同一问题', draft: '甲稿' };
  const second = { ...first, eventId: 'a b', draft: '乙稿' };
  for (const item of [first, second]) {
    assert.ok(q.enqueue(item).accepted);
    assert.ok(inbox.add(q.takeNext(context)).accepted);
  }
  for (const eventId of [prefix + 'A', prefix + 'B', 'a\nb', 'a\u2028b']) {
    const invalid = { ...first, eventId, draft: '不应入审' };
    assert.deepEqual(inbox.add(invalid), { accepted: false, reason: 'invalid' });
    assert.deepEqual(q.enqueue(invalid), { accepted: false, reason: 'invalid' });
    assert.equal(q.hasSeen(invalid), false);
  }
  assert.equal(q.size, 0);
  assert.deepEqual(inbox.list(context).map(({ eventId, draft }) => [eventId, draft]),
    [[prefix, first.draft], [second.eventId, second.draft]]);
  assert.equal(q.enqueue(first).reason, 'duplicate');
  assert.equal(inbox.add(first).reason, 'duplicate');
});

test('容量、FIFO、同房事件去重、代次隔离、精确过期和去重上限', () => {
  let now = 0;
  const q = createScReplyQueue({ limit: 2, ttlMs: 100, dedupeTtlMs: 500, dedupeMax: 4, now: () => now });
  const a = { roomId: '101', generation: 1, eventId: 'a' };
  assert.equal(q.enqueue(a).accepted, true);
  assert.equal(q.enqueue({ ...a, generation: 2 }).reason, 'duplicate');
  assert.equal(q.enqueue({ ...a, eventId: 'b' }).accepted, true);
  assert.equal(q.enqueue({ ...a, eventId: 'c' }).reason, 'full');
  assert.equal(q.takeNext({ ...a, generation: 2 }), null);
  assert.equal(q.takeNext({ ...a, roomId: '202' }), null);
  assert.equal(q.takeNext(a).eventId, 'a');
  assert.equal(q.takeNext(a).eventId, 'b');
  assert.equal(q.enqueue({ ...a, roomId: '202' }).accepted, true);
  assert.equal(q.enqueue({ ...a, eventId: 'c' }).reason, 'duplicate');
  assert.equal(q.enqueue({ ...a, eventId: 'd' }).reason, 'full');
  now = 100;
  assert.equal(q.takeNext({ ...a, roomId: '202' }), null);
  assert.equal(q.size, 0);
  now = 500;
  assert.equal(q.enqueue(a).accepted, true);
  q.clear();
  assert.equal(q.size, 0);
});

test('忙时最多 16 条，超额仍展示并豁免。无 ID 重放按时间区分，过期零发送', async () => {
  const h = fixture(enabled);
  h.state.aiReplyState.busy = true;
  for (const start_time of [1, 1, 2]) h.sc(event(undefined, { start_time }));
  for (let i = 0; i < 15; i++) h.sc(event('f' + i, { uid: String(i + 100) }));
  h.sc(event('f14', { uid: '114' }));
  assert.equal(h.feed.length, 17);
  assert.equal(h.scReplyQueue.size, 16);
  assert.ok(h.isScExempt('114'));
  h.tick(45000);
  h.state.aiReplyState.busy = false;
  await h.drainScReplyQueue();
  h.sc(event('f14', { uid: '114' }));
  await flush();
  assert.equal(h.feed.length, 17);
  assert.equal(h.scReplyQueue.size, 0);
  assert.deepEqual(h.sent, []);
});

test('重连期间旧连接消息无效，同态 LIVE 和重放不清空等待项或重复感谢', async () => {
  const h = fixture(enabled);
  await h.connectDanmuWs();
  h.packet();
  const old = h.sockets.at(-1);
  h.state.aiReplyState.busy = true;
  h.packetSc(event('r'));
  old.onclose({ code: 1006 });
  old.onclose({ code: 1006 });
  assert.equal(h.timers.size, 1);
  h.packetSc(event('late'), old);
  h.fire(2000);
  await flush();
  assert.equal(h.sockets.length, 2);
  h.packet();
  h.packet('LIVE');
  h.packetSc(event('r'));
  h.packetSc(event('late'), old);
  assert.equal(h.feed.length, 1);
  assert.equal(h.scReplyQueue.size, 1);
  h.state.aiReplyState.busy = false;
  await h.drainScReplyQueue();
  await flush();
  h.packetSc(event('r'));
  assert.deepEqual(h.labels(), pair);
  assert.equal(h.feed.length, 1);
  assert.equal(h.timers.size, 0);
});

test('挂起的回答超时释放 AI，迟到失败不污染下一条，异常后可恢复', async () => {
  const h = fixture(enabled);
  const slow = Promise.withResolvers();
  h.state.simulateScAnswer = () => slow.promise;
  h.sc(event('slow'));
  assert.equal(h.state.aiReplyState.busy, true);
  h.fire(45000);
  await flush();
  assert.equal(h.state.aiReplyState.busy, false);
  h.state.simulateScAnswer = async () => { throw Error('合成错误详情'); };
  h.sc(event('bad'));
  h.state.simulateScAnswer = async () => '已恢复';
  h.sc(event('next'));
  await flush();
  slow.reject(Error('迟到详情'));
  await flush();
  assert.deepEqual(h.labels(), pair);
  assert.equal(h.state.aiReplyState.lastReply, '已恢复');
  assert.ok(!/详情/.test(h.logs.join(' ')));
  assert.equal(h.timers.size, 0);
});

test('换房取消在途和等待项，新房相同 ID 独立，切回仍挡住旧重放', async () => {
  const h = fixture(enabled);
  const slow = Promise.withResolvers();
  h.state.simulateScAnswer = () => slow.promise;
  h.sc(event('same'));
  h.sc(event('waiting'));
  await h.switchRoom('20002');
  h.packet();
  assert.equal(h.scReplyQueue.size, 0);
  h.state.simulateScAnswer = async () => '新回答';
  h.sc(event('same'));
  await flush();
  slow.resolve('迟到回答');
  await flush();
  assert.deepEqual(h.labels(), pair);
  assert.ok(h.sent.every(item => item.roomId === '20002' && item.generation === 1));
  assert.equal(h.state.aiReplyState.lastReply, '新回答');
  await h.switchRoom('10001');
  h.packet();
  h.sc(event('same'));
  await flush();
  assert.deepEqual(h.labels(), pair);
  assert.equal(h.timers.size, 0);
});

test('回退再开启、下播再开播、关停或超过发送期限，已排入管理员队列的旧回复全部失效', async () => {
  for (const reason of ['toggle', 'live', 'shutdown', 'deadline']) {
    const h = fixture(enabled);
    const gate = Promise.withResolvers();
    h.enqueueAdminTask('合成占位', () => gate.promise);
    h.sc(event('deferred'));
    await flush();
    assert.equal(h.read().adminQueue.pendingInteraction, 2);
    if (reason === 'toggle') { h.toggle(false); h.toggle(true); }
    if (reason === 'live') {
      await h.connectDanmuWs();
      h.packet();
      h.packet('PREPARING');
      h.packet('LIVE');
    }
    if (reason === 'shutdown') h.state.shutdownRequested = true;
    if (reason === 'deadline') h.tick(45000);
    gate.resolve();
    await flush();
    h.sc(event('deferred'));
    await flush();
    assert.deepEqual(h.labels(), [], reason);
    assert.equal(h.state.aiReplyState.sent, 0);
    assert.ok(h.drained());
  }
});

test('迟到的发送回执不能给新房记账，感谢不跨房执行', async () => {
  const h = fixture(enabled);
  const ack = Promise.withResolvers();
  const labels = [];
  h.state.sendDanmaku = (_, uid, label) => { labels.push(label); return ack.promise; };
  h.sc(event('sent'));
  await flush();
  await h.switchRoom('20002');
  h.packet();
  ack.resolve(true);
  await flush();
  assert.deepEqual(labels, ['SC回答']);
  assert.equal(h.state.aiReplyState.sent, 0);
  assert.equal(h.state.aiReplyState.lastReply, '');
  assert.ok(h.drained());
});

test('关键任务先行，连续两组 SC 后给普通待发一次机会', async () => {
  const h = fixture(enabled);
  const order = [];
  const gate = Promise.withResolvers();
  h.enqueueAdminTask('合成占位', () => gate.promise);
  const send = h.state.sendDanmaku;
  h.state.sendDanmaku = (...args) => { order.push(args[2]); return send(...args); };
  h.enqueueAdminTask('AI回复', () => order.push('普通'));
  for (const id of ['x', 'y', 'z']) h.sc(event(id));
  h.enqueueAdminTask('发送警告', () => order.push('关键'));
  await flush();
  gate.resolve();
  await flush();
  assert.deepEqual(order.slice(0, 6), ['关键', ...pair, ...pair, '普通']);
  assert.ok(h.drained());
});

test('队列排空后再次入队仍遵守发送间隔', async () => {
  const fresh = fixture(enabled);
  fresh.sc(event('one'));
  await flush();
  fresh.sc(event('two'));
  await flush();
  assert.deepEqual(fresh.labels(), [...pair, ...pair]);
  assert.deepEqual(fresh.sent.map(s => s.at - fresh.sent[0].at), [0, 6000, 12000, 18000]);
});

test('持续 SC 不能占满公共互动队列。过期任务不再消耗发送间隔', async () => {
  const h = fixture(enabled);
  const gate = Promise.withResolvers();
  h.enqueueAdminTask('合成占位', () => gate.promise);
  for (let i = 0; i < 60; i++) {
    h.sc(event('burst' + i));
    await flush();
  }
  const staged = h.read().adminQueue.pendingInteraction;
  assert.equal(staged, 4);
  assert.equal(h.scReplyQueue.size, 16);
  assert.equal(h.feed.length, 60);
  assert.equal(h.enqueueAdminTask('AI回复', () => h.ordinary.push('保留')), true);
  h.tick(45000);
  const start = h.state.Date.now();
  gate.resolve();
  await flush();
  assert.ok(h.drained());
  assert.equal(h.state.Date.now() - start, 6000);
  assert.deepEqual(h.ordinary, ['保留']);
  assert.deepEqual(h.sent, []);
  assert.equal(h.scReplyQueue.size, 0);
});

test('关闭再开启可立即接收新事件，挂起模型晚到不重复感谢或回写', async () => {
  const h = fixture(enabled);
  const gate = Promise.withResolvers();
  h.state.simulateScAnswer = () => gate.promise;
  h.sc(event('first'));
  h.sc(event('second'));
  h.toggle(false);
  h.sc(event('first'));
  h.toggle(true);
  h.state.simulateScAnswer = async () => '新任务';
  h.sc(event('next'));
  await flush();
  gate.resolve('旧任务');
  await flush();
  assert.equal(h.state.aiReplyState.lastReply, '新任务');
  assert.deepEqual(h.labels(), pair);
  assert.equal(h.timers.size, 0);
});

test('回答返回时只剩一个公共位置，等待两个空位再提交，避免只提交半组或重新生成', async () => {
  const h = fixture(enabled);
  const gate = Promise.withResolvers(), answer = Promise.withResolvers();
  let calls = 0;
  h.enqueueAdminTask('合成占位', () => gate.promise);
  h.state.simulateScAnswer = () => { calls++; return answer.promise; };
  h.sc(event('last-slot'));
  for (let i = 0; i < 99; i++) h.enqueueAdminTask('AI回复', () => h.ordinary.push(i));
  answer.resolve('合成回答');
  await flush();
  assert.equal(h.read().adminQueue.pendingInteraction, 99);
  assert.equal(h.state.aiReplyState.busy, false);
  gate.resolve();
  await flush();
  assert.deepEqual(h.labels(), pair);
  assert.equal(calls, 1);
  assert.equal(h.ordinary.length, 99);
  assert.ok(h.drained());
});

const b2 = { ...enabled, enableScIntent: true };
const clipId = 'BV1ab411c7De';

test('B2 真实拆包：去重后只向本地假服务交付编号，待核正文不进入回答桩', async () => {
  const h = fixture(b2);
  await h.connectDanmuWs();
  h.packet();
  const requests = [];
  let calls = 0;
  h.state.simulateScAnswer = async () => { calls++; return '禁止执行'; };
  const analyze = h.state.analyzeScMessage;
  h.state.analyzeScMessage = (input, violation) => {
    const result = analyze(input, violation);
    if (result.lookup) requests.push(structuredClone(result.lookup));
    return result;
  };
  const data = event('video', { message: '推荐 https://www.bilibili.com/video/' + clipId + '?p=2&src=demo' });
  h.packetSc(data);
  h.packetSc(data);
  await flush();
  assert.deepEqual(requests, [{ bv: clipId }]);
  assert.equal(calls, 0);
  assert.equal(h.feed.length, 1);
  assert.ok(h.isScExempt('73'));
  assert.deepEqual(h.labels(), ['SC感谢']);
  assert.equal(h.state.aiReplyState.sent, 0);
  assert.ok(!/合成观众|推荐|123|demo|BV1|解析异常/.test(h.logs.join(' ')));
});

test('B2 在展示清理与截断之前识别，短链、多号、敏感、低置信和待查证都只模拟感谢', async () => {
  for (const message of ['[https://b23.tv/demo]谢谢', '谢谢' + '。'.repeat(250) + clipId,
    clipId + ' BV1Cd4y1x7Ta', 'UID 90001 谢谢', '无法判断', '游戏攻略是什么？',
    'https://invalid.example/video/' + clipId, '谢谢' + '。'.repeat(1024)]) {
    const h = fixture(b2);
    let calls = 0;
    h.state.simulateScAnswer = async () => { calls++; return '不允许'; };
    h.sc(event('review', { message }));
    await flush();
    assert.deepEqual(h.labels(), ['SC感谢']);
    assert.equal(calls, 0);
    assert.equal(h.state.aiReplyState.lastReply, '');
    assert.ok(h.drained());
  }
});

test('B2 开关独立回退，默认和字符串真值均沿用 B1。切换时取消旧等待项', async () => {
  for (const cfg of [enabled, { ...enabled, enableScIntent: 'true' }]) {
    const h = fixture(cfg);
    h.state.analyzeScMessage = () => { throw Error('关闭时不能执行识别'); };
    h.sc(event('old', { message: clipId }));
    await flush();
    assert.deepEqual(h.labels(), pair);
  }
  const h = fixture(enabled);
  h.state.aiReplyState.busy = true;
  h.sc(event('waiting', { message: clipId }));
  assert.equal(h.scReplyQueue.size, 1);
  h.applyFeatureState({ enableScIntent: true });
  assert.equal(h.scReplyQueue.size, 0);
  h.state.aiReplyState.busy = false;
  h.sc(event('new', { message: clipId }));
  await flush();
  assert.deepEqual(h.labels(), ['SC感谢']);
  h.applyFeatureState({ enableScIntent: false });
  assert.equal(h.enabled(), true);
  h.sc(event('rollback', { message: clipId }));
  await flush();
  assert.deepEqual(h.labels(), ['SC感谢', ...pair]);
  assert.equal(h.timers.size, 0);
});

test('B2 沿用现有词库标记，命中时停止正文与查证，豁免和展示不变', async () => {
  const h = fixture(b2);
  h.state.isViolation = () => true;
  h.state.aiReplyState.busy = true;
  h.sc(event('flag', { message: '谢谢主播' }));
  const item = h.scReplyQueue.takeNext(h.taskContext());
  assert.equal(item.text, '');
  assert.equal(item.analysis.needsReview, true);
  assert.equal(item.analysis.lookup, null);
  h.sc(event('flag-video', { message: clipId }));
  assert.equal(h.scReplyQueue.takeNext(h.taskContext()).analysis.lookup, null);
  h.state.aiReplyState.busy = false;
  h.sc(event('flag-again', { message: '哈哈哈哈' }));
  await flush();
  assert.ok(h.feed.every(x => x.violation));
  assert.equal(h.isScExempt('73'), true);
  assert.deepEqual(h.labels(), ['SC感谢']);
});

test('B2 四类低风险互动各一次本地回答与感谢，保持 6000 毫秒间隔', async () => {
  const replies = new Set();
  for (const message of ['谢谢主播', '推荐试试看', '今晚几点开播？', '哈哈笑死']) {
    const h = fixture(b2);
    h.sc(event('ok', { message }));
    await flush();
    assert.deepEqual(h.labels(), pair);
    assert.equal(h.sent[1].at - h.sent[0].at, 6000);
    assert.equal(h.state.aiReplyState.sent, 1);
    replies.add(h.state.aiReplyState.lastReply);
  }
  assert.equal(replies.size, 4);
});

test('B4 review inbox stages pending evidence without auto reply', async () => {
  const h = fixture(b2);
  h.sc(event('review-inbox', { message: 'recommend ' + clipId }));
  await flush();
  const context = h.taskContext();
  const pending = h.scReviewInbox.list(context);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].lookup.bv, clipId);
  assert.equal(pending[0].verification.reason, 'disabled');
  assert.equal(h.labels().length, 1);
  assert.equal(h.state.aiReplyState.sent, 0);
  assert.equal(h.scReviewInbox.confirm(pending[0].key, { ...context, roomId: 'other' }).reason, 'not-found');
  assert.equal(h.scReviewInbox.update(pending[0].key, context, { draft: 'manual draft' }).ok, true);
  assert.equal(h.scReviewInbox.confirm(pending[0].key, context).item.status, 'confirmed');
  assert.equal(h.scReviewInbox.list(context).length, 0);
});

// 在同一 VM 中注册实际审核处理器，使用内存请求和响应，不监听端口。
function reviewFixture(sourceFactory) {
  const h = fixture(b2, sourceFactory);
  const routes = new Map();
  h.state.app = {
    get: (path, fn) => routes.set('GET ' + path, fn),
    post: (path, fn) => routes.set('POST ' + path, fn)
  };
  let external = 0;
  h.state.fetch = h.state.callDeepSeekText = () => { external++; throw Error('禁止外发'); };
  vm.runInContext(section('function currentScReviewContext(', "app.get('/api/settings',"), h.state);
  function review(action = '', body = {}) {
    const handler = routes.get(action ? 'POST /api/sc-review/' + action : 'GET /api/sc-review');
    assert.equal(typeof handler, 'function');
    const result = { status: 200 };
    handler({ body }, {
      status(code) { result.status = code; return this; },
      json(data) { result.data = data; }
    });
    assert.ok(result.data);
    return result;
  }
  return { ...h, review, externalCalls: () => external };
}

test('B4 confirm 当前代次确认后仅执行一次人工正文', async () => {
  const h = reviewFixture();
  h.sc(event('review-current', { message: 'recommend ' + clipId }));
  await flush();
  const [item] = h.review().data.items;
  assert.equal(item.status, 'pending');
  assert.deepEqual(h.labels(), ['SC感谢']);
  const draft = '合成审核正文';
  const result = h.review('confirm', { key: item.key, draft });
  assert.equal(result.status, 200);
  assert.equal(result.data.queued, true);
  await flush();
  assert.ok(h.drained());
  assert.equal(h.externalCalls(), 0);
  assert.deepEqual(h.sent.slice(1).map(s => [s.label, s.text]), [['SC审核回复', draft]]);
  assert.equal(h.sent[1].at - h.sent[0].at, 6000);
});

test('B4 满队拒绝后保留待审草稿，释放容量后只执行一次重试', async () => {
  const h = reviewFixture();
  h.sc(event('review-full', { message: 'recommend ' + clipId }));
  await flush();
  const [{ key }] = h.review().data.items;
  const gate = Promise.withResolvers();
  h.enqueueAdminTask('合成占位', () => gate.promise);
  await flush();
  for (let i = 0; i < 100; i++) assert.ok(h.enqueueAdminTask('合成占位', () => {}));
  const draft = '满队保留的合成正文';
  const original = { key, draft };
  const rejected = h.review('confirm', { ...original });
  assert.equal(rejected.status, 503);
  assert.equal(rejected.data.ok, false);
  const pending = h.review().data.items;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].key, key);
  assert.equal(pending[0].status, 'pending');
  assert.equal(pending[0].draft, draft);
  assert.deepEqual(h.labels(), ['SC感谢']);

  // 只移除本例 VM 中的占位任务，避免模拟排空耗尽审核有效期。
  h.state.discardPendingAdminInteractions();
  gate.resolve();
  await flush();
  assert.ok(h.drained());
  // 容量恢复后，原请求重放不能代替刷新后的人工确认。
  assert.equal(h.review('confirm', { ...original }).status, 409);
  assert.equal(h.review('confirm', { ...original, confirmRevision: 0 }).status, 409);
  await flush();
  assert.ok(h.drained());
  assert.deepEqual(h.labels(), ['SC感谢']);
  const [restored] = h.review().data.items;
  assert.equal(restored.key, key);
  assert.equal(restored.draft, draft);
  assert.equal(restored.confirmRevision, 1);
  const retry = h.review('confirm', { key, confirmRevision: restored.confirmRevision });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.queued, true);
  await flush();
  assert.ok(h.drained());
  assert.equal(h.review().data.items.length, 0);
  assert.deepEqual(h.sent.slice(1).map(s => [s.label, s.text]), [['SC审核回复', draft]]);
  assert.equal(h.externalCalls(), 0);
});

test('B4 确认隔离：开关重置、换房或等待到期后不执行旧正文', async () => {
  for (const reason of ['重置', '换房', '到期']) {
    const h = sourceReviewFixture(async () => reviewEvidence());
    h.sc(event('review-isolation', { message: 'recommend ' + clipId }));
    await flush();
    const [{ key, verification }] = h.review().data.items;
    assert.equal(verification.ok, true);
    const body = { key, draft: '失效的合成正文' };
    if (reason === '换房') {
      const room = h.state.ROOM_ID;
      h.state.ROOM_ID = '20002';
      assert.equal(h.review().data.items.length, 0);
      assert.equal(h.review('confirm', body).status, 404);
      h.state.ROOM_ID = room;
    }
    const gate = Promise.withResolvers();
    assert.ok(h.enqueueAdminTask('合成占位', () => gate.promise));
    await flush();
    const queuedAt = h.state.Date.now();
    assert.equal(h.review('confirm', body).data.queued, true);
    if (reason === '重置') {
      h.toggle(false);
      h.toggle(true);
      assert.equal(h.enabled(), true);
    } else if (reason === '换房') {
      h.state.ROOM_ID = '20002';
    } else {
      // 占位任务结束后，串行队列还会等待一次发送间隔。
      h.tick(45000 - h.state.ADMIN_SEND_GAP_MS);
    }
    gate.resolve();
    await flush();
    assert.ok(h.drained(), reason);
    assert.equal(h.state.Date.now() - queuedAt, reason === '到期' ? 45000 : 6000);
    assert.deepEqual(h.labels(), ['SC感谢'], reason);
    assert.equal(h.externalCalls(), 0, reason);
    if (reason === '到期') {
      const items = h.review().data.items;
      assert.equal(items.length, 1, '排队超时后应恢复一条待审稿');
      assert.ok(items[0].key === key);
      assert.equal(items[0].status, 'pending');
      assert.equal(items[0].draft, body.draft);
      assert.equal(items[0].verification.ok, true);

      // 恢复后原请求可能迟到，不能覆盖新稿或代替第二次人工确认。
      const draft = '超时后重新编辑的合成正文';
      assert.equal(h.review('edit', { key, draft, confirmRevision: items[0].confirmRevision }).status, 200);
      // 超时前的编辑与跳过既可能带旧版本，也可能来自省略版本的旧面板。
      const delayed = [
        h.review('edit', { key, draft: '旧编辑', confirmRevision: 0 }),
        h.review('edit', { key, draft: '无版本旧编辑' }),
        h.review('skip', { key, confirmRevision: 0 })
      ];
      assert.deepEqual(delayed.map(result => result.status), [409, 409, 409]);
      assert.ok(delayed.every(result => !result.data.ok && !result.data.item));
      assert.equal(h.review('confirm', body).status, 409, '超时前的确认请求不能重新入队');
      await flush();
      assert.deepEqual(h.labels(), ['SC感谢']);
      const [pending] = h.review().data.items;
      assert.equal(pending.draft, draft);
      const retry = { key, confirmRevision: pending.confirmRevision };
      assert.equal(h.review('confirm', retry).data.queued, true);
      assert.equal(h.review('confirm', retry).status, 409);
      await flush();
      assert.ok(h.drained());
      assert.deepEqual(h.sent.slice(1).map(s => [s.label, s.text]), [['SC审核回复', draft]]);
      assert.equal(h.externalCalls(), 0);
    }
  }
});

// 仅在测试中注入合成来源。走实际 B3 校验，时间和数据都与真实房间无关。
function reviewEvidence(summary = '合成视频讲解了基础操作', capturedAt = 1000) {
  return {
    bv: clipId, sourceId: 'fixture', authorized: true, capturedAt, expiresAt: capturedAt + 600000,
    title: '合成标题', description: '合成简介',
    content: { sourceId: 'fixture', verified: true, summary }
  };
}

function sourceReviewFixture(query) {
  // 核验、收件箱和执行队列共用可控时钟。
  const h = reviewFixture(() => createScSourceVerifier({
    enabled: true, allowedSourceIds: ['fixture'], now: () => h.state.Date.now(), query
  }));
  return h;
}

const reviewThanks = ['SC感谢', '感谢你的 ￥123 SC，牛圣记你一功！'];
const reviewMessages = h => h.sent.map(s => [s.label, s.text]);

// 从实际面板取得脚本和卡片模板，只替换浏览器节点及传输层。
function mountReviewPanel(h) {
  let html;
  const watch = h.read();
  vm.runInNewContext(section("app.get('/dashboard'", "app.post('/v1/chat/completions'"), {
    app: { get: (_, handler) => handler({}, { setHeader() {}, send(page) { html = page; } }) },
    roomGeneration: watch.roomGeneration, adminQueueGeneration: watch.adminQueueGeneration,
    ADMIN_BACKLOG_STEP: 1, ADMIN_WAIT_WARN_MS: 100, ADMIN_RUN_WARN_MS: 200, AI_REPLY_MIN_MEDAL: 25, BOSS_MEDAL: 35,
    reviewBundle: ''
  }, { timeout: 500 });
  const template = html.match(/<template id="scReviewCard">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(template && template.includes('<textarea'));
  const elements = {};
  const document = { body: {}, getElementById: id => elements[id] };
  document.activeElement = document.body;
  function element() {
    const events = new Map();
    let disabled = false;
    return {
      textContent: '', value: '',
      // 模拟键盘聚焦的按钮被禁用后，焦点落回页面的情况。
      get disabled() { return disabled; },
      set disabled(value) {
        disabled = !!value;
        if (disabled && document.activeElement === this) document.activeElement = document.body;
      },
      focus() { if (!disabled && !this.hidden) document.activeElement = this; },
      addEventListener(name, fn) { events.set(name, fn); },
      emit(name) { if (!this.disabled) return events.get(name)(); }
    };
  }
  for (const [, id] of html.matchAll(/\bid="(scReview\w*)"/g)) elements[id] = element();
  const rows = [];
  elements.scReviewList.append = row => rows.push(row);
  elements.scReviewList.replaceChildren = () => { rows.length = 0; };
  elements.scReviewCard.content = { firstElementChild: { cloneNode() {
    const fields = { strong: element(), '.evidence': element(), '.saved': element(), textarea: element() };
    const actions = {};
    for (const [, action] of template.matchAll(/data-action="(\w+)"/g)) {
      actions[action] = Object.assign(element(), { disabled: true, dataset: { action } });
    }
    return {
      fields, actions, input: fields.textarea,
      querySelector: selector => fields[selector],
      querySelectorAll: selector => selector === 'button' ? Object.values(actions) : [],
      remove() { rows.splice(rows.indexOf(this), 1); }
    };
  } } };
  const requests = [];
  let unexpected = 0;
  const script = html.slice(html.indexOf('function createScReviewPanel()'), html.indexOf('const scReviewPanel ='));
  const panel = vm.runInNewContext(script + '\ncreateScReviewPanel()', {
    document, switchingFromRoomGeneration: undefined,
    Date: h.state.Date, AbortController, setTimeout, clearTimeout,
    async fetch(url, options) {
      const action = /^\/api\/sc-review(?:\/(edit|confirm|skip))?$/.exec(url)?.[1];
      if ((!action && url !== '/api/sc-review') || (options.method || 'GET') !== (action ? 'POST' : 'GET') ||
          options.mode !== 'same-origin' || options.redirect !== 'error') {
        unexpected++;
        throw Error('禁止非审核请求');
      }
      const body = options.body ? JSON.parse(options.body) : {};
      const { status, data } = h.review(action, body);
      requests.push([action || '预览', body.confirmRevision, status]);
      return { ok: status === 200, status, json: async () => JSON.parse(JSON.stringify(data)) };
    }
  }, { timeout: 500 });
  panel.sync({ ...watch, featureFlags: { enableScReplyQueue: h.enabled() } });
  assert.equal(elements.scReview.hidden, false);
  elements.scReview.open = true;
  return { panel, elements, rows, requests, document, unexpected: () => unexpected };
}

test('B4 面板主路径：预览恢复稿、编辑后人工确认，模拟执行一次', async () => {
  const h = sourceReviewFixture(async () => reviewEvidence());
  h.sc(event('panel-main', { message: '推荐 ' + clipId }));
  await flush();
  const [original] = h.review().data.items;
  // 直接布置恢复态，不重复测试排队超时机制。
  assert.ok(h.scReviewInbox.confirm(original.key, h.taskContext()).ok);
  assert.ok(h.scReviewInbox.reopen(original.key, h.taskContext(), 0).ok);
  const ui = mountReviewPanel(h);
  ui.elements.scReview.emit('toggle');
  await flush();
  assert.equal(ui.rows.length, 1);
  const [{ fields, input, actions }] = ui.rows;
  assert.match(fields.strong.textContent, /恢复待审/);
  assert.match(fields['.evidence'].textContent, /合成标题[\s\S]*合成简介[\s\S]*已核验内容/);
  assert.equal(input.value, reviewEvidence().content.summary);
  const draft = '人工编辑后的合成正文';
  input.value = draft;
  input.emit('input');
  await actions.edit.emit('click');
  await flush();
  assert.equal(h.review().data.items[0].draft, draft);
  assert.deepEqual(reviewMessages(h), [reviewThanks]);
  await actions.confirm.emit('click');
  await flush();
  assert.deepEqual(ui.requests, [['预览', undefined, 200], ['edit', 1, 200], ['confirm', 2, 200]]);
  assert.match(ui.elements.scReviewStatus.textContent, /已加入模拟队列/);
  assert.equal(ui.rows.length, 0);
  assert.equal(h.review().data.items.length, 0);
  assert.ok(h.drained());
  assert.deepEqual(reviewMessages(h), [reviewThanks, ['SC审核回复', draft]]);
  assert.equal(h.sent[1].at - h.sent[0].at, 6000);
  assert.equal(h.externalCalls() + ui.unexpected(), 0);
});

test('B4 面板清空正文后刷新不回填建议、不提交空稿', async () => {
  const h = sourceReviewFixture(async () => reviewEvidence());
  h.sc(event('panel-empty', { message: '推荐 ' + clipId }));
  await flush();
  const ui = mountReviewPanel(h);
  ui.elements.scReview.emit('toggle');
  await flush();
  const original = reviewEvidence().content.summary;
  assert.equal(ui.rows.length, 1);
  assert.equal(ui.rows[0].input.value, original);
  assert.equal(ui.rows[0].actions.confirm.disabled, false);
  ui.rows[0].input.value = '';
  ui.rows[0].input.emit('input');
  await ui.elements.scReviewRefresh.emit('click');
  assert.equal(ui.rows.length, 1);
  const [{ input, actions }] = ui.rows;
  assert.equal(input.value, '');
  assert.equal(actions.edit.disabled, true);
  assert.equal(actions.confirm.disabled, true);
  await actions.edit.emit('click');
  await actions.confirm.emit('click');
  await flush();
  assert.deepEqual(ui.requests, [['预览', undefined, 200], ['预览', undefined, 200]]);
  assert.equal(h.review().data.items[0].draft, original);
  assert.deepEqual(reviewMessages(h), [reviewThanks]);
  assert.equal(h.externalCalls() + ui.unexpected(), 0);
});

test('B4 面板连续满队：每次 503 都保稿并作废刚提交的版本', async () => {
  const h = reviewFixture();
  h.sc(event('panel-full', { message: 'recommend ' + clipId }));
  await flush();
  const ui = mountReviewPanel(h);
  ui.elements.scReview.emit('toggle');
  await flush();
  const [{ key }] = h.review().data.items;
  const gate = Promise.withResolvers();
  assert.ok(h.enqueueAdminTask('合成占位', () => gate.promise));
  await flush();
  for (let i = 0; i < 100; i++) assert.ok(h.enqueueAdminTask('合成占位', () => {}));

  const draft = '连续满队时保留的人工稿';
  for (const revision of [0, 1]) {
    const [row] = ui.rows;
    if (!revision) {
      row.input.value = draft;
      row.input.emit('input');
    }
    await row.actions.confirm.emit('click');
    assert.deepEqual(ui.requests.at(-1), ['confirm', revision, 503]);
    assert.match(ui.elements.scReviewStatus.textContent, /队列已满.*刷新/);
    assert.ok(row.actions.confirm.disabled && row.actions.edit.disabled && row.actions.skip.disabled);
    const before = ui.requests.length;
    ui.panel.sync({ ...h.read(), featureFlags: { enableScReplyQueue: h.enabled() } });
    await flush();
    assert.equal(ui.requests.length, before);
    assert.equal(row.input.value, draft);
    const [pending] = h.review().data.items;
    assert.equal(pending.confirmRevision, revision + 1);
    assert.equal(pending.draft, draft);
    await ui.elements.scReviewRefresh.emit('click');
    assert.equal(ui.rows[0].input.value, draft);
    assert.equal(ui.rows[0].actions.confirm.disabled, false);
  }

  h.state.discardPendingAdminInteractions();
  gate.resolve();
  await flush();
  assert.equal(h.review('confirm', { key, draft, confirmRevision: 1 }).status, 409);
  await flush();
  assert.ok(h.drained());
  assert.deepEqual(h.labels(), ['SC感谢']);

  // 容量恢复后，只有面板再次人工确认最新版本才能执行保留的正文。
  const beforeRetry = ui.requests.length;
  await ui.rows[0].actions.confirm.emit('click');
  await flush();
  assert.deepEqual(ui.requests.slice(beforeRetry), [['confirm', 2, 200]]);
  assert.equal(ui.rows.length, 0);
  assert.equal(h.review().data.items.length, 0);
  assert.ok(h.drained());
  assert.deepEqual(h.sent.slice(1).map(s => [s.label, s.text]), [['SC审核回复', draft]]);
  assert.equal(ui.unexpected(), 0);
  assert.equal(h.externalCalls(), 0);
});

// 只丢失首次确认的回包。服务端仍走原审核路由和内存模拟队列。
function mountLostConfirmPanel(h) {
  const confirmations = [];
  const ui = mountReviewPanel({ ...h, review(action, body) {
    const response = h.review(action, body);
    if (action === 'confirm') {
      confirmations.push([body.confirmRevision, response.status]);
      if (confirmations.length === 1) throw Error('模拟确认响应丢失');
    }
    return response;
  } });
  ui.elements.scReview.emit('toggle');
  return { ...ui, confirmations };
}

test('B4 面板确认丢包：已受理的稿件刷新后只留本页副本，清除不重发', async () => {
  const h = reviewFixture();
  h.sc(event('lost-accepted', { message: 'recommend ' + clipId }));
  await flush();
  const ui = mountLostConfirmPanel(h);
  await flush();
  const [row] = ui.rows;
  const draft = '丢包前的人工稿 <示例>';
  row.input.value = draft;
  row.input.emit('input');
  await row.actions.confirm.emit('click');
  await flush();
  assert.deepEqual(ui.confirmations, [[0, 200]]);
  assert.match(ui.elements.scReviewStatus.textContent, /结果未知/);
  assert.ok(row.actions.confirm.disabled && row.actions.edit.disabled && row.actions.skip.disabled);
  ui.panel.sync({ ...h.read(), featureFlags: { enableScReplyQueue: true } });
  await flush();
  assert.equal(ui.requests.length, 1);
  assert.equal(h.review().data.items.length, 0);
  await ui.elements.scReviewRefresh.emit('click');
  assert.equal(ui.rows.length, 1);
  assert.equal(ui.rows[0], row);
  assert.equal(row.input.value, draft);
  assert.equal(row.input.readOnly, true);
  assert.match(row.fields.strong.textContent, /确认结果未知/);
  assert.match(ui.elements.scReviewStatus.textContent, /结果未知/);
  assert.match(ui.elements.scReviewCount.textContent, /待审 0/);
  assert.ok(row.actions.confirm.disabled && row.actions.edit.disabled && row.actions.skip.disabled);
  assert.equal(row.actions.dismiss.hidden, false);
  await row.actions.dismiss.emit('click');
  assert.equal(ui.rows.length, 0);
  assert.equal(ui.requests.length, 2);
  assert.deepEqual(ui.confirmations, [[0, 200]]);
  assert.deepEqual(h.sent.slice(1).map(s => s.text), [draft]);
  assert.ok(h.drained());
  assert.equal(ui.unexpected() + h.externalCalls(), 0);
});

test('B4 面板丢包恢复：模拟队列超时后只读副本恢复为新版待审，不自动确认', async () => {
  const h = reviewFixture();
  h.sc(event('lost-timeout', { message: 'recommend ' + clipId }));
  await flush();
  const ui = mountLostConfirmPanel(h);
  await flush();
  const gate = Promise.withResolvers();
  assert.ok(h.enqueueAdminTask('合成占位', () => gate.promise));
  await flush();
  const [row] = ui.rows;
  const draft = '需重新核对的人工稿';
  row.input.value = draft;
  row.input.emit('input');
  await row.actions.confirm.emit('click');
  await ui.elements.scReviewRefresh.emit('click');
  assert.ok(row.input.readOnly && row.actions.confirm.disabled);
  assert.deepEqual(h.labels(), ['SC感谢']);
  h.tick(45000 - h.state.ADMIN_SEND_GAP_MS);
  gate.resolve();
  await flush();
  ui.panel.sync({ ...h.read(), featureFlags: { enableScReplyQueue: true } });
  await flush();
  assert.equal(ui.rows.length, 1);
  assert.equal(ui.rows[0], row);
  assert.equal(row.input.value, draft);
  assert.equal(row.input.readOnly, false);
  assert.equal(row.actions.dismiss.hidden, true);
  assert.equal(row.actions.confirm.disabled, false);
  assert.match(row.fields.strong.textContent, /恢复待审/);
  assert.match(ui.elements.scReviewStatus.textContent, /重新核对/);
  assert.match(ui.elements.scReviewCount.textContent, /待审 1/);
  assert.deepEqual(ui.confirmations, [[0, 200]]);
  assert.deepEqual(h.labels(), ['SC感谢']);
  await row.actions.confirm.emit('click');
  await flush();
  assert.deepEqual(ui.confirmations, [[0, 200], [1, 200]]);
  assert.deepEqual(h.sent.slice(1).map(s => s.text), [draft]);
  assert.ok(h.drained());
  assert.equal(ui.unexpected() + h.externalCalls(), 0);
});

test('B4 面板丢包隔离：重复刷新不复制或阻塞其他稿，换房后副本消失', async () => {
  const h = reviewFixture();
  h.sc(event('lost-scope', { message: 'recommend ' + clipId }));
  await flush();
  const ui = mountLostConfirmPanel(h);
  await flush();
  const [row] = ui.rows;
  row.input.value = '仅在原房核对';
  row.input.emit('input');
  await row.actions.confirm.emit('click');
  await flush();
  h.sc(event('other-in-scope', { message: 'recommend ' + clipId }));
  await flush();
  for (let i = 0; i < 3; i++) await ui.elements.scReviewRefresh.emit('click');
  assert.equal(ui.rows.length, 2);
  assert.match(ui.elements.scReviewCount.textContent, /待审 1/);
  assert.equal(row.input.readOnly, true);
  assert.equal(row.fields['.evidence'].textContent.includes(clipId), false);
  assert.equal(ui.rows[1].actions.skip.disabled, false);
  await ui.rows[1].actions.skip.emit('click');
  assert.equal(ui.rows.length, 1);
  assert.match(ui.elements.scReviewCount.textContent, /待审 0/);
  const before = ui.requests.length;
  ui.elements.scReview.open = false;
  ui.panel.sync({ ...h.read(), roomId: '20002', featureFlags: { enableScReplyQueue: true } });
  assert.equal(ui.rows.length, 0);
  assert.equal(ui.elements.scReviewStatus.textContent, '');
  await row.actions.dismiss.emit('click');
  assert.equal(ui.elements.scReviewStatus.textContent, '');
  assert.equal(ui.requests.length, before);
  assert.deepEqual(ui.confirmations, [[0, 200]]);
  assert.equal(ui.unexpected() + h.externalCalls(), 0);
});

test('B4 面板双窗口：保存新稿后旧版确认不得覆盖或执行', async () => {
  const h = reviewFixture();
  h.sc(event('two-editors', { message: 'recommend ' + clipId }));
  await flush();
  const editor = mountReviewPanel(h);
  const other = mountReviewPanel(h);
  editor.elements.scReview.emit('toggle');
  other.elements.scReview.emit('toggle');
  await flush();
  const [current] = editor.rows;
  const [old] = other.rows;
  const draft = '合成新稿';
  const local = '另一窗口的合成旧稿';
  old.input.value = local;
  old.input.emit('input');
  current.input.value = draft;
  current.input.emit('input');
  await current.actions.edit.emit('click');
  assert.deepEqual(editor.requests.at(-1), ['edit', 0, 200]);
  assert.equal(h.review().data.items[0].draft, draft);
  assert.doesNotMatch(current.fields.strong.textContent, /恢复待审/);

  // 两个窗口都从版本 0 开始，旧确认在另一窗口保存成功后才抵达。
  await old.actions.confirm.emit('click');
  await flush();
  assert.equal(h.externalCalls() + editor.unexpected() + other.unexpected(), 0);
  assert.deepEqual(other.requests.at(-1), ['confirm', 0, 409]);
  assert.equal(old.input.value, local);
  assert.ok(old.actions.confirm.disabled && old.actions.edit.disabled && old.actions.skip.disabled);
  assert.match(other.elements.scReviewStatus.textContent, /刷新待审.*重新核对/);
  const [pending] = h.review().data.items;
  assert.equal(pending.confirmRevision, 1);
  assert.equal(pending.draft, draft);
  assert.deepEqual(h.sent.slice(1), []);

  await current.actions.confirm.emit('click');
  await flush();
  assert.deepEqual(editor.requests.at(-1), ['confirm', 1, 200]);
  assert.deepEqual(h.sent.slice(1).map(s => s.text), [draft]);
  assert.equal(h.review().data.items.length, 0);
  assert.ok(h.drained());
  assert.equal(h.externalCalls() + editor.unexpected() + other.unexpected(), 0);
});

test('B4 面板超时恢复：旧确认冲突保稿，刷新后须重新人工确认', async () => {
  const h = sourceReviewFixture(async () => reviewEvidence());
  h.sc(event('panel-timeout', { message: '推荐 ' + clipId }));
  await flush();
  const first = mountReviewPanel(h);
  const second = mountReviewPanel(h);
  first.elements.scReview.emit('toggle');
  second.elements.scReview.emit('toggle');
  await flush();
  const local = '另一窗口尚未提交的人工稿';
  const [old] = second.rows;
  old.input.value = local;
  old.input.emit('input');

  // 阻塞合成队首，连同限频等待恰好达到排队超时边界。
  const gate = Promise.withResolvers();
  assert.ok(h.enqueueAdminTask('合成占位', () => gate.promise));
  await flush();
  const queuedAt = h.state.Date.now();
  await first.rows[0].actions.confirm.emit('click');
  assert.deepEqual(first.requests.at(-1), ['confirm', 0, 200]);
  h.tick(45000 - h.state.ADMIN_SEND_GAP_MS);
  gate.resolve();
  await flush();
  assert.equal(h.state.Date.now() - queuedAt, 45000);
  assert.equal(h.review().data.items[0].confirmRevision, 1);
  assert.deepEqual(reviewMessages(h), [reviewThanks]);

  await old.actions.confirm.emit('click');
  assert.deepEqual(second.requests.at(-1), ['confirm', 0, 409]);
  assert.match(second.elements.scReviewStatus.textContent, /刷新待审.*重新核对/);
  assert.equal(old.input.value, local);
  assert.ok(old.actions.confirm.disabled && old.actions.edit.disabled && old.actions.skip.disabled);
  second.panel.sync({ ...h.read(), featureFlags: { enableScReplyQueue: h.enabled() } });
  await flush();
  assert.equal(second.requests.length, 2);
  assert.equal(h.review().data.items[0].draft, reviewEvidence().content.summary);
  assert.ok(h.drained());

  await second.elements.scReviewRefresh.emit('click');
  await flush();
  const [restored] = second.rows;
  assert.match(restored.fields.strong.textContent, /恢复待审/);
  assert.ok(restored.fields['.saved'].textContent.includes(reviewEvidence().content.summary));
  assert.equal(restored.input.value, local);
  assert.equal(restored.actions.confirm.disabled, false);
  assert.deepEqual(reviewMessages(h), [reviewThanks]);
  await restored.actions.confirm.emit('click');
  await flush();
  assert.deepEqual(second.requests, [
    ['预览', undefined, 200], ['confirm', 0, 409], ['预览', undefined, 200], ['confirm', 1, 200]
  ]);
  assert.deepEqual(reviewMessages(h), [reviewThanks, ['SC审核回复', local]]);
  assert.equal(h.review().data.items.length, 0);
  assert.ok(h.drained());
  assert.equal(h.externalCalls() + first.unexpected() + second.unexpected(), 0);
});

test('B4 面板兼容监听切房与开关回退，旧预览不得回写', async () => {
  const h = sourceReviewFixture(async () => reviewEvidence());
  // 监听夹具原本只返回空开关表。沿用实际 SC 开关，为无关开关补齐关闭值。
  for (const key of vm.runInContext('FEATURE_KEYS', h.state)) h.state[key] ??= false;
  vm.runInContext(section('function featureStateNow()', 'function applyFeatureState('), h.state);
  const before = h.read();
  assert.equal(before.featureFlags.enableScReplyQueue, true);
  h.sc(event('panel-room', { message: '原房推荐 ' + clipId }));
  await flush();
  const ui = mountReviewPanel(h);
  ui.elements.scReview.emit('toggle');
  assert.equal(ui.requests.length, 1);
  // 此时旧预览已经返回，面板仍在等异步解析。
  ui.panel.pause();
  // 审核夹具禁止所有外部查询，直接提供合成房间状态，保留切房和队列重置流程。
  h.state.resolveRoom = async () => {
    h.state.wsState.realRoomId = h.state.ROOM_ID;
    h.state.wsState.liveStatus = 1;
  };
  await h.switchRoom('20002');
  h.packet();
  await flush();
  assert.equal(ui.rows.length, 0);
  const after = h.read();
  assert.notEqual(after.adminQueueGeneration, before.adminQueueGeneration);
  assert.notEqual(after.roomId, before.roomId);
  h.sc(event('panel-room', { message: '新房推荐 ' + clipId }));
  await flush();
  ui.panel.sync(after);
  await flush();
  assert.equal(ui.rows.length, 1);
  assert.match(ui.rows[0].fields.strong.textContent, /新房推荐/);
  await ui.rows[0].actions.skip.emit('click');
  assert.deepEqual(ui.requests.at(-1), ['skip', 0, 200]);
  assert.equal(h.review().data.items.length, 0);
  h.toggle(false);
  const disabled = h.read();
  assert.equal(disabled.featureFlags.enableScReplyQueue, false);
  ui.panel.sync(disabled);
  await ui.elements.scReviewRefresh.emit('click');
  await flush();
  assert.equal(ui.elements.scReview.hidden, true);
  assert.equal(ui.requests.length, 3);
  assert.deepEqual(h.labels(), ['SC感谢', 'SC感谢']);
  assert.equal(h.externalCalls() + ui.unexpected(), 0);
});

test('B4 面板隐私：查证仅传视频编号，审核请求只带操作必需字段', async () => {
  const lookups = [];
  const h = sourceReviewFixture(async lookup => {
    lookups.push(Object.keys(lookup).join() === 'bv' && lookup.bv === clipId);
    return reviewEvidence();
  });
  for (const id of ['panel-private-a', 'panel-private-b']) {
    h.sc(event(id, { message: '推荐 ' + clipId }));
    await flush();
  }
  assert.ok(lookups.length > 0 && lookups.every(Boolean));
  // 仅记录字段名和正文比对结果，断言失败也不输出审核键或原始载荷。
  const draft = '人工撰写的演练正文';
  const fields = [];
  const ui = mountReviewPanel({ ...h, review(action, body) {
    fields.push([action || '预览', Object.keys(body).sort().join(), body.draft === draft]);
    return h.review(action, body);
  } });
  ui.elements.scReview.emit('toggle');
  await flush();
  assert.equal(ui.rows.length, 2);
  const [first, second] = ui.rows;
  first.input.value = draft;
  first.input.emit('input');
  await first.actions.edit.emit('click');
  await first.actions.confirm.emit('click');
  await second.actions.skip.emit('click');
  await flush();
  assert.deepEqual(fields, [
    ['预览', '', false],
    ['edit', 'confirmRevision,draft,key', true],
    ['confirm', 'confirmRevision,draft,key', true],
    ['skip', 'confirmRevision,key', false]
  ]);
  assert.equal(h.externalCalls() + ui.unexpected(), 0);
});

test('B4 核验成功只预填可编辑摘要，确认后只执行编辑稿一次', async () => {
  const requests = [];
  const h = sourceReviewFixture(async lookup => {
    requests.push(lookup);
    return reviewEvidence();
  });
  const sc = event('verified', { message: '推荐 ' + clipId });
  h.sc(sc);
  h.sc(sc);
  await flush();
  assert.deepEqual(requests, [{ bv: clipId }]);
  const items = h.review().data.items;
  assert.equal(items.length, 1);
  const { key, draft, verification, status } = items[0];
  assert.equal(status, 'pending');
  assert.equal(verification.ok, true);
  assert.equal(verification.evidence.bv, clipId);
  assert.equal(verification.evidence.sourceId, 'fixture');
  assert.equal(draft, reviewEvidence().content.summary);
  const edited = '人工修改后的合成回复';
  assert.equal(h.review('edit', { key, draft: edited }).status, 200);
  assert.equal(h.review().data.items[0].draft, edited);
  await flush();
  assert.deepEqual(reviewMessages(h), [reviewThanks]);
  assert.equal(h.review('confirm', { key }).status, 409);
  const result = h.review('confirm', { key, confirmRevision: 1 });
  assert.equal(result.status, 200);
  assert.equal(result.data.queued, true);
  assert.equal(h.review('confirm', { key }).data.ok, false);
  assert.equal(h.review('confirm', { key, confirmRevision: 1 }).status, 409);
  await flush();
  assert.ok(h.drained());
  assert.deepEqual(reviewMessages(h), [reviewThanks, ['SC审核回复', edited]]);
  assert.equal(h.sent[1].at - h.sent[0].at, 6000);
  assert.equal(h.externalCalls(), 0);
});

test('B4 无效正文不能回退到核验建议或覆盖已保存草稿', async () => {
  const h = sourceReviewFixture(async () => reviewEvidence());
  h.sc(event('review-invalid-draft', { message: 'recommend ' + clipId }));
  await flush();
  const [item] = h.review().data.items;
  assert.ok(item.verification.ok && item.draft);
  const { key } = item;
  for (const draft of ['', ' \t ', null, false, 0, {}, ['正文'], '\u0000', '“”', '鱼鱼猫：']) {
    for (const action of ['confirm', 'edit']) {
      const rejected = h.review(action, { key, draft });
      assert.equal(rejected.status, 400);
      assert.equal(rejected.data.ok, false);
      assert.deepEqual(h.review().data.items, [item]);
    }
  }
  await flush();
  assert.deepEqual(reviewMessages(h), [reviewThanks]);

  const edited = '重新核对后的人工稿';
  assert.equal(h.review('edit', { key, draft: edited }).status, 200);
  assert.equal(h.review('confirm', { key, confirmRevision: 1, draft: '  ' }).status, 400);
  assert.equal(h.review().data.items[0].draft, edited);
  assert.equal(h.review('confirm', { key, confirmRevision: 1 }).status, 200);
  await flush();
  assert.ok(h.drained());
  assert.deepEqual(reviewMessages(h), [reviewThanks, ['SC审核回复', edited]]);
  assert.equal(h.sent[1].at - h.sent[0].at, 6000);
  assert.equal(h.externalCalls(), 0);
});

test('B4 审核正文超限或表情残缺时保留待审稿，边界正文原样执行一次', async () => {
  const h = sourceReviewFixture(async () => reviewEvidence());
  h.sc(event('review-draft-limit', { message: 'recommend ' + clipId }));
  await flush();
  const [item] = h.review().data.items;
  assert.ok(item.verification.ok && item.draft);
  const { key } = item;
  const limit = h.state.MAX_DANMU_LENGTH;
  const draft = '甲'.repeat(limit - 2) + '🙂';
  for (const invalid of ['甲' + draft, '🙂' + '甲'.repeat(limit - 1), '甲'.repeat(limit - 1) + '\ud83d']) {
    for (const action of ['edit', 'confirm']) {
      assert.equal(h.review(action, { key, draft: invalid }).status, 400, action);
      assert.deepEqual(h.review().data.items, [item]);
    }
  }
  await flush();
  assert.deepEqual(reviewMessages(h), [reviewThanks]);
  assert.equal(h.review('edit', { key, draft }).data.item.draft, draft);
  assert.equal(h.review('confirm', { key, confirmRevision: 1 }).data.queued, true);
  await flush();
  assert.ok(h.drained());
  assert.deepEqual(reviewMessages(h), [reviewThanks, ['SC审核回复', draft]]);
  assert.equal(h.externalCalls(), 0);
});

test('B4 证据先于草稿到期，拒绝确认且不覆盖原稿，仍可跳过', async () => {
  let calls = 0;
  const h = sourceReviewFixture(async () => {
    calls++;
    return { ...reviewEvidence(), expiresAt: 31000 };
  });
  h.sc(event('review-expired-source', { message: clipId }));
  await flush();
  const [item] = h.review().data.items;
  assert.ok(item.verification.ok && item.draft);
  const { key } = item;
  h.tick(item.verification.evidence.expiresAt - h.state.Date.now());
  assert.ok(h.state.Date.now() - item.createdAt < h.scReviewInbox.ttlMs);
  for (const body of [{ key }, { key, draft: '替换稿' }]) {
    assert.equal(h.review('confirm', body).status, 409);
  }
  const [pending] = h.review().data.items;
  assert.equal(pending.status, 'pending');
  assert.equal(pending.draft, item.draft);
  assert.equal(pending.verification.ok, false);
  assert.equal(pending.verification.reason, 'expired');
  assert.deepEqual(pending.verification.evidence, item.verification.evidence);
  const edit = h.review('edit', { key, draft: '留存人工稿' });
  assert.equal(edit.data.item.verification.reason, 'expired');
  assert.equal(h.review('confirm', { key }).status, 409);
  assert.equal(h.review('confirm', { key, confirmRevision: 1 }).status, 409);
  assert.equal(h.review('skip', { key }).status, 409);
  assert.equal(h.review('skip', { key, confirmRevision: 1 }).data.skipped, true);
  await flush();
  assert.equal(calls, 1);
  assert.deepEqual(reviewMessages(h), [reviewThanks]);
  assert.equal(h.externalCalls(), 0);
});

test('B4 证据在限频等待中到期时恢复待审，仍有一毫秒有效期时只执行一次', async () => {
  for (const remaining of [0, 1]) {
    const h = sourceReviewFixture(async () => ({ ...reviewEvidence(), expiresAt: 7000 + remaining }));
    h.sc(event('review-source-gap', { message: clipId }));
    await flush();
    const [item] = h.review().data.items;
    assert.ok(item.verification.ok && item.draft);
    const draft = '合成人工稿';
    const result = h.review('confirm', { key: item.key, draft });
    assert.equal(result.data.queued, true);
    await flush();
    assert.ok(h.drained());
    assert.equal(item.verification.evidence.expiresAt - h.state.Date.now(), remaining);
    if (!remaining) {
      const [pending] = h.review().data.items;
      assert.deepEqual(reviewMessages(h), [reviewThanks]);
      assert.equal(pending.key, item.key);
      assert.equal(pending.draft, draft);
      assert.equal(pending.verification.reason, 'expired');
      assert.equal(h.review('confirm', { key: item.key }).status, 409);
      assert.equal(h.review('skip', { key: item.key }).status, 409);
      assert.equal(h.review().data.items[0].draft, draft);
      const skip = h.review('skip', { key: item.key, confirmRevision: pending.confirmRevision });
      assert.equal(skip.data.skipped, true);
      assert.equal(h.review().data.items.length, 0);
    } else {
      assert.deepEqual(reviewMessages(h), [reviewThanks, ['SC审核回复', draft]]);
      assert.equal(h.review().data.items.length, 0);
    }
    assert.equal(h.externalCalls(), 0);
  }
});

test('B4 审核稿在排队期间到期不执行，尚余一毫秒时只执行一次', async () => {
  for (const remaining of [1, 0]) {
    // 关闭来源，单独验证人工稿的有效期，不受核验证据截止时间影响。
    const h = reviewFixture();
    h.sc(event('review-draft-age', { message: clipId }));
    await flush();
    const [item] = h.review().data.items;
    assert.notEqual(item.verification?.ok, true);
    const expiresAt = item.createdAt + h.scReviewInbox.ttlMs;
    h.tick(expiresAt - h.state.Date.now() - h.state.ADMIN_SEND_GAP_MS - remaining);
    const gate = Promise.withResolvers();
    assert.ok(h.enqueueAdminTask('合成占位', () => gate.promise));
    await flush();
    const draft = '合成人工稿';
    const result = h.review('confirm', { key: item.key, draft });
    assert.equal(result.status, 200);
    assert.equal(result.data.queued, true);
    gate.resolve();
    await flush();
    assert.ok(h.drained());
    assert.equal(expiresAt - h.state.Date.now(), remaining);
    assert.equal(h.externalCalls(), 0);
    if (remaining) {
      assert.deepEqual(reviewMessages(h), [reviewThanks, ['SC审核回复', draft]]);
    } else {
      assert.deepEqual(reviewMessages(h), [reviewThanks]);
      assert.equal(h.review('confirm', { key: item.key }).status, 404);
    }
  }
});

test('B4 超长核验摘要只保留证据，空稿不能直接确认', async () => {
  const summary = '甲'.repeat(39) + '🙂';
  const h = sourceReviewFixture(async () => reviewEvidence(summary));
  h.sc(event('review-long-summary', { message: clipId }));
  await flush();
  const [item] = h.review().data.items;
  assert.equal(item.verification.ok, true);
  assert.equal(item.verification.evidence.summary, summary);
  assert.equal(item.draft, '');
  assert.equal(h.review('confirm', { key: item.key }).status, 400);
  await flush();
  assert.deepEqual(h.review().data.items, [item]);
  assert.deepEqual(reviewMessages(h), [reviewThanks]);
  assert.equal(h.externalCalls(), 0);
});

test('B4 同号重新入审后旧请求不能确认、编辑或跳过新草稿', async () => {
  const h = sourceReviewFixture(async () => reviewEvidence(undefined, h.state.Date.now()));
  const sc = event('review-replay', { message: 'recommend ' + clipId });
  h.sc(sc);
  await flush();
  const [first] = h.review().data.items;
  const stale = { key: first.key, draft: '上次审核的合成稿' };
  h.toggle(false);
  h.toggle(true);
  h.tick(h.scReviewInbox.ttlMs + 1);
  assert.equal(h.review('confirm', stale).status, 404);

  h.sc(sc);
  await flush();
  const [fresh] = h.review().data.items;
  assert.ok(fresh.createdAt > first.createdAt);
  assert.equal(fresh.verification.ok, true);
  assert.equal(h.review('confirm', stale).status, 404);
  assert.equal(h.review('edit', stale).status, 404);
  assert.equal(h.review('skip', stale).status, 404);
  assert.deepEqual(h.review().data.items, [fresh]);
  await flush();
  assert.deepEqual(reviewMessages(h), [reviewThanks, reviewThanks]);

  const draft = '本次审核的合成稿';
  assert.equal(h.review('confirm', { key: fresh.key, draft }).status, 200);
  await flush();
  assert.deepEqual(reviewMessages(h), [reviewThanks, reviewThanks, ['SC审核回复', draft]]);
  assert.equal(h.externalCalls(), 0);
});

test('B4 核验的输入、收件箱与预览互不共享嵌套证据', async () => {
  const verifier = createScSourceVerifier({
    enabled: true, allowedSourceIds: ['fixture'], now: () => 1000, query: async () => reviewEvidence()
  });
  const verification = await verifier.verify({ bv: clipId });
  const inbox = createScReviewInbox();
  const context = { roomId: 'local', generation: 1 };
  const { key } = inbox.add({ ...context, eventId: 'snapshot', verification });
  const preview = inbox.list(context)[0].verification;
  preview.answer.summary = '改写预览';
  preview.evidence.title = '改写预览';
  assert.equal(verification.answer.summary, reviewEvidence().content.summary);
  verification.evidence.title = '改写输入';
  const current = inbox.get(key, context).verification;
  assert.equal(current.answer.summary, reviewEvidence().content.summary);
  assert.equal(current.evidence.title, reviewEvidence().title);
});

for (const stop of ['关闭', '超时']) {
  test('B4 核验' + stop + '释放忙碌状态，同编号新事件不接收旧结果', async () => {
    const late = Promise.withResolvers();
    let calls = 0;
    const h = sourceReviewFixture(() => ++calls === 1 ? late.promise : reviewEvidence('新事件摘要'));
    h.sc(event('waiting', { message: clipId }));
    await flush();
    assert.equal(calls, 1);
    assert.equal(h.state.aiReplyState.busy, true);
    if (stop === '关闭') h.toggle(false);
    else h.fire(45000);
    await flush();
    assert.equal(h.state.aiReplyState.busy, false);
    assert.equal(h.timers.size, 0);
    assert.equal(h.review().data.items.length, 0);
    assert.deepEqual(h.sent, []);
    if (stop === '关闭') h.toggle(true);
    h.sc(event('next', { message: clipId }));
    await flush();
    late.resolve(reviewEvidence('过期摘要'));
    await flush();
    assert.equal(calls, 2);
    const items = h.review().data.items;
    assert.equal(items.length, 1);
    assert.equal(items[0].verification.answer.summary, '新事件摘要');
    assert.equal(h.state.aiReplyState.busy, false);
    assert.deepEqual(reviewMessages(h), [reviewThanks]);
    assert.equal(h.externalCalls(), 0);
  });
}

test('B4 核验后跳过、过期、编号不符均不执行正文', async () => {
  for (const reason of ['跳过', '过期', '不符']) {
    const h = sourceReviewFixture(async () => reason === '不符'
      ? { ...reviewEvidence(), bv: 'BV1Cd4y1x7Ta' } : reviewEvidence());
    h.sc(event('closed', { message: clipId }));
    await flush();
    const [item] = h.review().data.items;
    const key = item.key;
    if (reason === '不符') {
      assert.equal(item.verification.reason, 'bv-mismatch');
      assert.equal(item.draft, '');
    } else {
      assert.equal(item.verification.ok, true);
      if (reason === '跳过') assert.equal(h.review('skip', { key }).data.skipped, true);
      else h.tick(h.scReviewInbox.ttlMs);
      assert.equal(h.review().data.items.length, 0);
      assert.equal(h.review('edit', { key, draft: '过期编辑' }).data.ok, false);
    }
    assert.equal(h.review('confirm', { key }).data.ok, false);
    await flush();
    assert.deepEqual(reviewMessages(h), [reviewThanks]);
    assert.equal(h.externalCalls(), 0);
  }
});

test('B4 同版交错保存：拒绝旧编辑和迟到确认，刷新保留本地稿', async () => {
  const h = reviewFixture();
  h.sc(event('overlapping-edits', { message: 'recommend ' + clipId }));
  await flush();
  let delayed;
  const first = mountReviewPanel({ ...h, review(action, body) {
    if (action === 'confirm' && !delayed) {
      delayed = { ...body };
      throw Error('模拟首次确认在抵达路由前中断');
    }
    return h.review(action, body);
  } });
  const second = mountReviewPanel(h);
  first.elements.scReview.emit('toggle');
  second.elements.scReview.emit('toggle');
  await flush();
  const [editor] = first.rows;
  const [other] = second.rows;
  editor.input.value = '中断前的合成稿';
  editor.input.emit('input');
  await editor.actions.confirm.emit('click');
  assert.equal(delayed.confirmRevision, 0);
  assert.ok(editor.actions.confirm.disabled);
  await first.elements.scReviewRefresh.emit('click');
  assert.equal(editor.input.value, delayed.draft);

  // 两个窗口基于同一版本提交，第二次保存发生在第一个窗口处理回包之前。
  const saved = '重新核对的合成稿';
  const local = '另一窗口尚未保存的合成稿';
  editor.input.value = saved;
  editor.input.emit('input');
  other.input.value = local;
  other.input.emit('input');
  const saving = editor.actions.edit.emit('click');
  await other.actions.edit.emit('click');
  await saving;
  assert.deepEqual(first.requests.at(-1), ['edit', 0, 200]);
  assert.deepEqual(second.requests.at(-1), ['edit', 0, 409]);
  assert.ok(other.actions.edit.disabled && other.actions.confirm.disabled && other.actions.skip.disabled);
  assert.equal(h.review('confirm', delayed).status, 409);
  await second.elements.scReviewRefresh.emit('click');
  await flush();
  assert.equal(other.input.value, local);
  assert.ok(other.fields['.saved'].textContent.includes(saved));
  assert.equal(other.actions.confirm.disabled, false);
  const [pending] = h.review().data.items;
  assert.equal(pending.confirmRevision, 1);
  assert.equal(pending.draft, saved);
  assert.deepEqual(h.sent.slice(1), []);
  assert.equal(h.externalCalls() + first.unexpected() + second.unexpected(), 0);

  await editor.actions.confirm.emit('click');
  await flush();
  assert.deepEqual(first.requests.at(-1), ['confirm', 1, 200]);
  assert.deepEqual(h.sent.slice(1).map(s => s.text), [saved]);
  assert.ok(h.drained());
  assert.equal(h.externalCalls() + first.unexpected() + second.unexpected(), 0);
});

function scLoadFixture() {
  const h = fixture(enabled);
  const targets = [];
  const drySend = h.state.sendDanmaku;
  h.state.sendDanmaku = (text, uid, label) => {
    targets.push(uid);
    return drySend(text, uid, label);
  };
  return { h, targets };
}

test('B5 混合积压：到期项不执行，有效项重放只模拟回复和感谢各一次', async () => {
  const { h, targets } = scLoadFixture();
  const old = event('expired', { uid: '101' });
  const fresh = event('fresh', { uid: '102' });
  h.state.aiReplyState.busy = true;
  h.sc(old);
  assert.equal(h.scReplyQueue.size, 1);
  h.tick(30000);
  h.sc(fresh);
  h.sc(fresh);
  assert.equal(h.scReplyQueue.size, 2);
  assert.equal(h.sent.length, 0);

  h.tick(15000);
  h.state.aiReplyState.busy = false;
  await h.drainScReplyQueue();
  await flush();
  h.sc(old);
  h.sc(fresh);
  await flush();
  assert.equal(h.feed.length, 2);
  assert.equal(h.scReplyQueue.size, 0);
  assert.deepEqual(targets, ['102', '102']);
  assert.deepEqual(h.labels(), pair);
  assert.equal(h.sent[1].at - h.sent[0].at, 6000);
  assert.equal(h.state.aiReplyState.sent, 1);
  assert.equal(h.state.aiReplyState.busy, false);
  assert.equal(h.timers.size, 0);
});

test('B5 模拟一小时：按实际积压、过期和模拟发送核对重放与限频', async t => {
  const { h, targets } = scLoadFixture();
  const q = h.scReplyQueue;
  const now = () => h.state.Date.now();
  const start = now();
  let accepted = 0, replays = 0, peak = 0, expired = 0, repeated = 0, lastSend = -Infinity;
  // 此场景所有投递均在首次到期前完成。取队时除返回项外减少的数量是实际清理量。
  const take = q.takeNext;
  q.takeNext = context => {
    const before = q.size;
    const item = take(context);
    expired += before - q.size - Number(!!item);
    return item;
  };

  for (let minute = 1; minute <= 60; minute++) {
    const congested = minute % 5 === 0;
    const ids = [];
    h.state.aiReplyState.busy = true;
    // 常规批次四条。拥塞时前十五条等满 45 秒，最后一条只等 15 秒。
    for (let i = 0; i < (congested ? 16 : 4); i++) {
      if (i === 15) h.tick(30000);
      const uid = String(minute * 100 + i);
      ids.push(uid);
      const input = event('load-' + uid, { uid });
      h.sc(input);
      assert.equal(q.size, ids.length);
      peak = Math.max(peak, q.size);
      if (i % 4 === 3) {
        h.sc(input);
        assert.equal(q.size, ids.length);
        replays++;
      }
    }
    assert.equal(h.feed.length, q.size);
    accepted += q.size;
    if (congested) h.tick(15000);
    h.state.aiReplyState.busy = false;
    await h.drainScReplyQueue();
    await flush();

    const expected = congested ? ids.slice(-1) : ids;
    const distinct = new Set(h.sent.map((s, i) => targets[i] + ':' + s.label));
    repeated += h.sent.length - distinct.size;
    assert.equal(repeated, 0);
    assert.deepEqual(targets, expected.flatMap(id => [id, id]));
    assert.deepEqual(h.labels(), expected.flatMap(() => pair));
    for (const { at } of h.sent) {
      assert.ok(at - lastSend >= 6000);
      lastSend = at;
    }
    assert.equal(q.size, 0);
    assert.ok(h.drained());
    assert.equal(h.state.aiReplyState.busy, false);
    assert.equal(h.timers.size, 0);
    assert.equal(accepted, expired + h.state.aiReplyState.sent);
    // 仅清空夹具采集数组，保留同一队列、去重记录和限频时钟。
    targets.length = h.sent.length = h.feed.length = h.logs.length = 0;
    const remaining = start + minute * 60000 - now();
    assert.ok(remaining >= 0);
    h.tick(remaining);
    if (minute % 5 === 0) {
      const { rss, heapUsed } = process.memoryUsage();
      t.diagnostic(JSON.stringify({ minute, accepted, replays, peak, pending: q.size, expired,
        replies: h.state.aiReplyState.sent, repeated, timers: h.timers.size, rss, heapUsed }));
    }
  }
  assert.equal(now() - start, 3600000);
  assert.deepEqual([accepted, replays, peak, expired, h.state.aiReplyState.sent], [384, 96, 16, 180, 204]);
});

test('B5 调试入口：区分启动时仅展示与模拟开播后实际进入待审', async t => {
  const initial = source.match(/^const wsState = \{[\s\S]*?^\};/m);
  const debug = source.match(/^if \(process\.env\.DEBUG_DANMU === '1' && DRY_RUN\) \{[\s\S]*?^\}/m);
  assert.ok(initial && debug);
  const startup = vm.runInNewContext(initial[0] + '\nwsState.liveStatus');
  assert.equal(startup, null);
  for (const active of [false, true]) {
    const h = reviewFixture();
    assert.equal(h.state.DRY_RUN, true);
    if (!active) h.state.wsState.liveStatus = startup;
    // 只在独立的模拟上下文注册调试路由，不启动服务或改动宿主环境。
    h.state.process = { env: { DEBUG_DANMU: '1' } };
    let inject;
    h.state.app.post = (route, handler) => {
      if (route === '/debug/sc') inject = handler;
    };
    vm.runInContext(debug[0], h.state);
    assert.equal(typeof inject, 'function');
    assert.equal(h.scReviewInbox.list(h.taskContext()).length, 0);
    const body = { uid: 1001, uname: '合成观众', text: 'recommend ' + clipId, price: 30 };
    let received = false;
    inject({ body }, { json: data => { received = data.ok; } });
    await flush();
    assert.equal(received, true);
    assert.equal(h.feed.length, 1);
    const { enabled, items } = h.review().data;
    assert.equal(enabled, active);
    assert.equal(items.length, active ? 1 : 0);
    if (active) {
      const pending = h.scReviewInbox.list(h.taskContext());
      assert.equal(pending.length, 1);
      assert.equal(pending[0].lookup.bv, clipId);
      assert.equal(pending[0].verification.reason, 'disabled');
      assert.equal(items[0].key, pending[0].key);
    }
    assert.deepEqual(h.labels(), active ? [pair[1]] : []);
    assert.equal(h.state.aiReplyState.sent, 0);
    assert.equal(h.externalCalls(), 0);
    assertNoScConnections();
    t.diagnostic(`模拟开播=${active}，待审=${items.length}，连接自检=${selfChecks}，自检后连接尝试=${scConnect.mock.callCount() - selfChecks}`);
    assert.equal(h.scReplyQueue.size, 0);
    assert.equal(h.state.aiReplyState.busy, false);
    assert.ok(h.drained());
    assert.equal(h.timers.size, 0);
  }
});

test('B4 路由前中断：刷新保稿后无需保存，同版再次人工确认只模拟执行一次', async () => {
  const h = reviewFixture();
  h.sc(event('retry-before-route', { message: 'recommend ' + clipId }));
  await flush();
  const draft = '合成审核稿';
  const attempts = [];
  const routed = [];
  const ui = mountReviewPanel({ ...h, review(action, body) {
    if (action === 'confirm') {
      attempts.push({ ...body });
      if (attempts.length === 1) throw Error('模拟首次确认未抵达路由');
    }
    if (action) routed.push([action, body.confirmRevision]);
    return h.review(action, body);
  } });
  ui.elements.scReview.emit('toggle');
  await flush();
  const [editor] = ui.rows;
  editor.input.value = draft;
  editor.input.emit('input');
  editor.actions.confirm.focus();
  assert.ok(ui.document.activeElement === editor.actions.confirm, '确认按钮未获得初始焦点');
  await editor.actions.confirm.emit('click');
  assert.ok(editor.actions.confirm.disabled);
  assert.match(ui.elements.scReviewStatus.textContent, /结果未知.*刷新.*未自动重试/);
  assert.ok(ui.document.activeElement === ui.elements.scReviewRefresh, '确认中断后焦点未回到刷新待审');

  await ui.elements.scReviewRefresh.emit('click');
  await flush();
  const [refreshed] = ui.rows;
  assert.ok(ui.document.activeElement === ui.elements.scReviewRefresh, '刷新后焦点丢失');
  assert.match(ui.elements.scReviewStatus.textContent, /已刷新.*重新核对/);
  assert.equal(refreshed.input.value, draft);
  assert.equal(refreshed.actions.confirm.disabled, false);
  assert.equal(h.review().data.items[0].confirmRevision, 0);
  assert.equal(attempts.length, 1);
  assert.deepEqual(routed, []);
  assert.deepEqual(h.labels(), ['SC感谢']);

  await refreshed.actions.confirm.emit('click');
  await flush();
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].confirmRevision, 0);
  assert.equal(attempts[0].draft, draft);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.deepEqual(routed, [['confirm', 0]]);
  assert.deepEqual(ui.requests.at(-1), ['confirm', 0, 200]);
  assert.deepEqual(h.sent.slice(1).map(s => [s.label, s.text]), [['SC审核回复', draft]]);
  assert.equal(h.review().data.items.length, 0);
  assert.ok(h.drained());
  assert.equal(h.externalCalls() + ui.unexpected(), 0);
});

test('B4 确认中断时保留用户已移走的焦点', async () => {
  const h = reviewFixture();
  h.sc(event('review-focus-moved', { message: 'recommend ' + clipId }));
  await flush();
  const ui = mountReviewPanel({ ...h, review(action, body) {
    if (action === 'confirm') throw Error('合成请求中断');
    return h.review(action, body);
  } });
  ui.elements.scReview.emit('toggle');
  await flush();
  const [editor] = ui.rows;
  editor.input.value = '合成审核稿';
  editor.input.emit('input');
  editor.actions.confirm.focus();
  const pending = editor.actions.confirm.emit('click');
  assert.ok(ui.document.activeElement === ui.document.body, '未模拟禁用按钮失焦');
  editor.input.focus();
  await pending;
  assert.match(ui.elements.scReviewStatus.textContent, /结果未知/);
  assert.ok(ui.document.activeElement === editor.input, '迟到的失败提示抢走了焦点');
  assert.deepEqual(h.labels(), ['SC感谢']);
  assert.equal(h.externalCalls() + ui.unexpected(), 0);
});

test('B4 确认中断前切到后台，隐藏页不抢焦点也不自动重试', async () => {
  const h = reviewFixture();
  h.sc(event('hidden-review', { message: '推荐 ' + clipId }));
  await flush();
  let attempts = 0;
  const ui = mountReviewPanel({ ...h, review(action, body) {
    if (action === 'confirm') {
      attempts++;
      throw Error('合成请求在路由前中断');
    }
    return h.review(action, body);
  } });
  ui.document.hidden = false;
  ui.elements.scReview.emit('toggle');
  await flush();
  const [editor] = ui.rows;
  editor.input.value = '后台保留的合成草稿';
  editor.input.emit('input');
  editor.actions.confirm.focus();
  assert.ok(ui.document.activeElement === editor.actions.confirm);
  const pending = editor.actions.confirm.emit('click');
  assert.ok(ui.document.activeElement === ui.document.body);
  // 请求已发起，面板处理失败前切到后台，期间没有手动移焦。
  ui.document.hidden = true;
  await pending;
  assert.ok(ui.document.activeElement === ui.document.body, '隐藏页不应将焦点移到刷新按钮');
  assert.match(ui.elements.scReviewStatus.textContent, /结果未知.*刷新.*未自动重试/);
  assert.ok(!ui.elements.scReviewRefresh.disabled && editor.actions.confirm.disabled);
  assert.equal(attempts, 1);
  assert.deepEqual(h.labels(), ['SC感谢']);
  assert.equal(h.externalCalls() + ui.unexpected(), 0);
});
