'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

const port = Number(process.env.PORT || 9981);
const baseUrl = 'http://127.0.0.1:' + port;
const danmuLogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-integration-danmu-'));
const failureDate = new Date();
const failureDay = `${failureDate.getFullYear()}-${String(failureDate.getMonth() + 1).padStart(2, '0')}-${String(failureDate.getDate()).padStart(2, '0')}`;
fs.mkdirSync(path.join(danmuLogDir, `danmu-${failureDay}.jsonl`));

async function requestJson(route, body) {
  const response = await fetch(baseUrl + route, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(route + ' HTTP ' + response.status + ': ' + JSON.stringify(data));
  return data;
}

async function waitForServer(child) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error('测试服务提前退出，exitCode=' + child.exitCode);
    try {
      const response = await fetch(baseUrl + '/api/settings');
      if (response.ok) return;
    } catch {}
    await delay(250);
  }
  throw new Error('等待集成测试服务启动超时');
}

async function waitUntil(check, message, timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(message);
}

async function assertSseHeartbeat(route) {
  const controller = new AbortController();
  const response = await fetch(baseUrl + route, { signal: controller.signal });
  assert.equal(response.status, 200, route + ' 应返回 HTTP 200');
  assert.match(response.headers.get('content-type') || '', /text\/event-stream/i, route + ' Content-Type 不正确');
  assert.match(response.headers.get('cache-control') || '', /no-cache/, route + ' 未禁用缓存');
  assert.equal(response.headers.get('x-accel-buffering'), 'no', route + ' 未关闭代理缓冲');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = '';
  const deadline = Date.now() + 2000;
  try {
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const result = await Promise.race([
        reader.read(),
        delay(remaining).then(() => ({ timeout: true }))
      ]);
      assert.notEqual(result.timeout, true, route + ' 未在期限内收到 SSE 心跳');
      if (result.done) break;
      received += decoder.decode(result.value, { stream: true });
      if (received.includes(': keep-alive\n\n')) return;
    }
    assert.fail(route + ' SSE 流提前结束或未收到心跳');
  } finally {
    await reader.cancel().catch(() => {});
    controller.abort();
  }
}

(async () => {
  // Windows 的 child.kill('SIGTERM') 会直接终止子进程。仅在测试子进程内触发同一退出处理器。
  const windows = process.platform === 'win32';
  const args = windows
    ? ['-e', "require('./proxy-fix.js'); process.once('message', () => { process.disconnect(); process.emit('SIGTERM'); });"]
    : [path.join(__dirname, '..', 'proxy-fix.js')];
  const child = spawn(process.execPath, args, {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      HTTPS_PORT: '0',
      DANMU_LOG_DIR: danmuLogDir,
      PROXY_DRY_RUN: '1',
      UI_INTEGRATION_TEST: '1',
      DEBUG_DANMU: '1',
      AI_REPLY_CHANCE: '1',
      AI_REPLY_MIN_GAP_MS: '1'
    },
    stdio: windows ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });

  try {
    await waitForServer(child);
    // 模拟首屏和 SSE 建连之间的新消息，相同正文也必须逐条显示。
    const message = { uid: 10002, admin: 1, text: '[测试表情]' };
    await requestJson('/debug/danmu', message);
    const previous = (await requestJson('/api/danmu-recent')).items.at(-1);
    await requestJson('/debug/danmu', message);
    const next = (await requestJson('/api/danmu-recent')).items.at(-1);
    assert.equal(next.text, message.text);
    assert.notEqual(previous.feedId, next.feedId);
    const stream = await fetch(baseUrl + '/events/danmu?after=' + encodeURIComponent(previous.feedId),
      { signal: AbortSignal.timeout(3000) });
    const reader = stream.body.getReader();
    let buffer = '';
    const decoder = new TextDecoder();
    try {
      while (!/^data: .+$/m.test(buffer) || !buffer.slice(buffer.indexOf('data: ')).includes('\n\n')) {
        const chunk = await reader.read();
        assert.ok(!chunk.done);
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      assert.equal(JSON.parse(buffer.match(/^data: (.+)$/m)[1]).feedId, next.feedId);
    } finally { await reader.cancel(); }


    // SSE 长连接：两个工作区通道均应发送正确响应头和心跳；客户端主动断开后服务仍可用。
    await assertSseHeartbeat('/events');
    await assertSseHeartbeat('/events/danmu');
    await requestJson('/api/settings');
    console.log('✓ SSE：Dashboard 日志流与弹幕流响应头、心跳、客户端断开恢复通过');

    // 当日 JSONL 文件路径预置为目录，模拟同步 appendFileSync 的 EISDIR。
    await requestJson('/api/settings', {
      enableDanmuLog: true,
      enableAutoBan: false,
      enableWarning: false,
      enableAiReplyAll: false,
      enableReplyVeteran: false,
      enableReplyBoss: false,
      enableDanmuWatch: false
    });
    await requestJson('/debug/danmu', { uid: '990099', uname: '存档写入失败测试', text: 'archive-write-failure' });
    await waitUntil(async () => output.includes('[存档] 写入失败'), '存档同步写入失败没有产生可观测日志');
    assert(output.includes('ENOTDIR') || output.includes('EISDIR'), '存档写入错误没有记录明确错误码');
    await requestJson('/api/settings', { enableDanmuLog: false });
    assert((await requestJson('/api/settings')).enableDanmuLog === false, '存档写入失败影响了主 API');

    // A. 词库 API -> 实时弹幕 -> 场控阶梯：只在内存改词库/违规记录，禁言走 DRY_RUN。
    await requestJson('/api/settings', {
      enableAiReview: false,
      enableAutoBan: true,
      enableWarning: true,
      enableLadder: true,
      enableDanmuWatch: true,
      enableReplyVeteran: true,
      enableAiReplyAll: true
    });
    const added = await requestJson('/api/words', { add: 'integration-spam' });
    assert(added.ok && added.words.includes('integration-spam'), '测试词没有进入内存词库');

    await requestJson('/debug/danmu', { uid: '990001', uname: '集成测试用户', text: 'integration-spam 第一次触发' });
    let violations = await requestJson('/api/violations');
    let record = violations.list.find(item => item.uid === '990001');
    assert(record, '词库命中后没有生成场控记录');
    assert.equal(record.count, 1, '首次违规计数不正确');
    assert.equal(record.lastAction, '警告', '默认首次违规应为警告');

    await requestJson('/debug/danmu', { uid: '990001', uname: '集成测试用户', text: 'integration-spam 第二次触发' });
    violations = await requestJson('/api/violations');
    record = violations.list.find(item => item.uid === '990001');
    assert.equal(record.count, 2, '同一用户两次违规没有正确累计');
    assert.equal(record.lastAction, '禁言10分钟', '第二次违规应升级到 10 分钟');

    // 关闭首次警告后，第一条违规应直接进入第一档禁言，不再被 0 分钟档拦住。
    await requestJson('/api/settings', { enableWarning: false });
    await requestJson('/debug/danmu', { uid: '990003', uname: '关闭警告测试用户', text: 'integration-spam 首次即处罚' });
    violations = await requestJson('/api/violations');
    const noWarningRecord = violations.list.find(item => item.uid === '990003');
    assert(noWarningRecord, '关闭首次警告后没有生成场控记录');
    assert.equal(noWarningRecord.lastAction, '禁言10分钟', '关闭首次警告后首次违规应直接禁言 10 分钟');

    // B. 直播状态模拟：下播暂停 FEATURE_KEYS，监听开关保留；开播恢复原快照。
    const before = await requestJson('/api/settings');
    const paused = await requestJson('/api/test/live', { state: 0 });
    assert(paused.ok && paused.paused, '下播没有进入暂停状态');
    assert.equal(paused.flags.enableAutoBan, false, '下播后场控开关未关闭');
    const pausedSettings = await requestJson('/api/settings');
    assert.equal(pausedSettings.enableDanmuWatch, true, '下播时弹幕监听不应关闭');
    const resumed = await requestJson('/api/test/live', { state: 1 });
    assert(resumed.ok && !resumed.paused, '开播没有恢复功能');
    const after = await requestJson('/api/settings');
    for (const key of ['enableAutoBan', 'enableWarning', 'enableLadder', 'enableReplyVeteran', 'enableAiReplyAll']) {
      assert.equal(after[key], before[key], '开播未恢复 ' + key);
    }
    assert.equal(after.enableDanmuWatch, true, '恢复后弹幕监听开关异常');

    // C. AI 回复链路：真实弹幕解析/粉丝牌分档/上下文/发送队列均走应用逻辑，模型由测试桩响应。
    const initialWatch = await requestJson('/api/danmu-watch');
    const initialSent = initialWatch.aiReply.sent;
    await requestJson('/debug/danmu', {
      uid: '990002',
      uname: 'AI集成测试用户',
      text: '今晚的比赛你怎么看？',
      medal: 30
    });
    await waitUntil(async () => {
      const watch = await requestJson('/api/danmu-watch');
      return watch.aiReply.sent > initialSent && watch.aiReply.lastReply.includes('集成测试 AI 回复');
    }, 'AI 回复没有经过模拟模型并进入发送队列');
    assert(output.includes('AI 调用已使用确定性模拟回复'), '未命中 AI 模型模拟桩');

    // D. 安全断言：测试模式跳过 B 站连接和后台任务。
    assert(output.includes('隔离模式已启用'), '测试隔离模式未启用');
    assert(!output.includes('全量弹幕监听启动'), '测试模式意外启动真实 B 站 WebSocket');

    console.log('✓ 系统集成：词库更新 -> 弹幕命中 -> 场控阶梯累计通过');
    console.log('✓ 系统集成：PREPARING 暂停 -> LIVE 恢复功能快照通过');
    console.log('✓ 系统集成：粉丝牌分档 -> 模拟 AI -> 演练发送队列通过');
    console.log('✓ 安全：未访问 B 站、未调用真实模型、未写入运行时配置/词库/违规文件。');
  } catch (error) {
    console.error('系统集成测试失败：' + (error.stack || error.message));
    if (output) console.error('测试服务日志：\n' + output.slice(-8000));
    process.exitCode = 1;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      if (windows) child.send('shutdown');
      else child.kill('SIGTERM');
    }
    if (child.exitCode === null && child.signalCode === null) {
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(7000)]);
    }
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      throw new Error('SIGTERM 后服务未在 7 秒内完成优雅退出');
    }
    assert.match(output, /收到 SIGTERM，正在安全退出/, '必须实际进入退出处理器');
    assert.equal(child.signalCode, null, '服务不应被信号直接杀死');
    assert.equal(child.exitCode, 1, '存档写入失败后应在 SIGTERM 收尾时以非零状态退出');
    let portReleased = false;
    try { await fetch(baseUrl + '/api/settings'); } catch { portReleased = true; }
    assert.equal(portReleased, true, '优雅退出后 HTTP 端口仍可访问');
    fs.rmSync(danmuLogDir, { recursive: true, force: true });
    // 模拟桌面端关闭 stdin 后仍有长连接或周期任务持有事件循环。
    const desktop = require('node:child_process').spawnSync(process.execPath,
      ['-e', "setInterval(() => {}, 60000); require('./desktop/host.cjs');"], {
        cwd: path.join(__dirname, '..'), windowsHide: true, input: '', encoding: 'utf8',
        env: { ...process.env, PORT: String(port), HTTPS_PORT: '0', UI_SMOKE_TEST: '1', PROXY_DRY_RUN: '1' },
        timeout: 6000
      });
    assert.ifError(desktop.error);
    assert.equal(desktop.status, 0, '桌面服务应在收尾后退出');
    assert.match(desktop.stdout, /服务已安全退出/);
    console.log('✓ 优雅退出：SIGTERM 幂等收尾、存档失败非零退出与 HTTP 端口释放通过');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
