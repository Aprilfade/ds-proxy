'use strict';

const assert = require('node:assert/strict');

async function checkDashboardFeatureControls(browser, baseUrl, failures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const posts = [];
  const initial = {
    enableAutoBan: true, enableWarning: false, enableDanmuWatch: true,
    enableAiReplyAll: true, enableKeywordReply: false, enableLadder: true,
    enableIdleChat: false, enableReplyVeteran: true, enableReplyBoss: false,
    enableAttackGuard: true, enableLiveLearn: false, enableAiReview: true,
    enableUnbanNotice: false, enableDanmuLog: true,
    ladderMinutes: [0, 10, 60, 1440], attackLadderMinutes: [0, 10, 60, 1440],
    roomId: '10001', roomHistory: []
  };
  await page.route('**/api/settings', async route => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: initial });
  });
  await page.route('**/api/danmu-watch', route => route.fulfill({ json: {
    roomId: '10001', roomGeneration: 0, adminQueueGeneration: 0,
    enabled: true, connected: true, loginMode: 'login', realRoomId: '10001',
    liveStatus: 1, danmuCount: 0, scExempt: 0, aiReply: { sent: 0 },
    featureFlags: initial
  } }));
  try {
    await page.goto(baseUrl + '/dashboard', { waitUntil: 'domcontentloaded' });
    await page.locator('#toggleDanmuLog').waitFor({ state: 'attached' });
    await page.waitForFunction(() => document.getElementById('toggleAutoBan').checked === true);
    assert.equal(await page.locator('.control-group').count(), 3);
    assert.deepEqual(await page.locator('.control-group-title').allTextContents(), ['场控防护', 'AI 互动', '监听与记录']);
    assert.equal(await page.locator('.controls input[type="checkbox"]').count(), 14);
    assert.equal(await page.locator('#toggleAutoBan').locator('xpath=ancestor::label').locator('.switch-state').innerText(), '已启用');
    assert.equal(await page.locator('#toggleWarning').locator('xpath=ancestor::label').locator('.switch-state').innerText(), '已关闭');
    const saveResponse = page.waitForResponse(response => response.url().includes('/api/settings') && response.request().method() === 'POST');
    await page.locator('#toggleWarning').locator('xpath=ancestor::label').click();
    await saveResponse;
    assert.equal(await page.locator('#toggleWarning').locator('xpath=ancestor::label').locator('.switch-state').innerText(), '已启用');
    assert.deepEqual(posts, [{ enableWarning: true }]);
    console.log('通过 交互 /dashboard：14 个开关分组、服务端状态呈现与单项设置提交（API 已拦截）');
  } catch (error) {
    failures.push('交互 /dashboard 功能开关：' + error.message);
  } finally {
    await context.close();
  }
}

async function checkDashboardLogWorkbench(browser, baseUrl, failures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const fixtures = Array.from({ length: 505 }, (_, index) => ({
    type: index === 504 ? 'error' : ['req', 'search', 'reply', 'error'][index % 4],
    time: String(index).padStart(4, '0'),
    message: index === 504 ? 'ban denied for user 1001' : index === 6 ? 'search cycling team' : 'event ' + index
  }));
  await page.route('**/api/settings', route => route.fulfill({ json: {
    enableAutoBan: true, enableWarning: false, enableDanmuWatch: true,
    enableAiReplyAll: true, enableKeywordReply: false, enableLadder: true,
    enableIdleChat: false, enableReplyVeteran: true, enableReplyBoss: false,
    enableAttackGuard: true, enableLiveLearn: false, enableAiReview: true,
    enableUnbanNotice: false, enableDanmuLog: true,
    ladderMinutes: [0, 10, 60, 1440], attackLadderMinutes: [0, 10, 60, 1440],
    roomId: '10001', roomHistory: []
  } }));
  await page.route('**/events', route => route.fulfill({
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
    body: 'retry: 3600000\n\n' + fixtures.map(entry => 'data: ' + JSON.stringify(entry) + '\n\n').join('')
  }));
  try {
    await page.goto(baseUrl + '/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('#logs .log-entry').length === 500);
    assert.equal(await page.locator('#logCount').innerText(), '500 / 500 条');
    assert.equal(await page.locator('#logs .log-entry').first().locator('.log-time').innerText(), '0005');
    await page.locator('#logTypeFilter').selectOption('error');
    assert.equal(await page.locator('#logs .log-entry:visible').count(), 126);
    await page.locator('#logTypeFilter').selectOption('all');
    assert.equal(await page.locator('#logs .log-entry:visible').count(), 500);
    await page.locator('#logTypeFilter').selectOption('error');
    assert.equal(await page.locator('#logs .log-entry:visible').count(), 126);
    assert.match(await page.locator('#logs .log-entry:visible').last().innerText(), /ban denied/);
    await page.locator('#logTypeFilter').selectOption('all');
    await page.locator('#logSearch').fill('cycling team');
    assert.equal(await page.locator('#logs .log-entry:visible').count(), 1);
    await page.locator('#logSearch').fill('no matching entry');
    assert.equal(await page.locator('#logs .log-entry:visible').count(), 0);
    await page.locator('#logSearch').clear();
    await page.locator('#logFollow').click();
    assert.equal(await page.locator('#logFollow').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#logFollow').innerText(), '恢复跟随');
    await page.locator('#logFollow').click();
    assert.equal(await page.locator('#logFollow').getAttribute('aria-pressed'), 'true');
    await page.locator('#logClear').click();
    assert.equal(await page.locator('#logs .log-entry').count(), 0);
    assert.equal(await page.locator('#logCount').innerText(), '0 / 0 条');
    console.log('通过 交互 /dashboard 日志工作台：SSE、类型筛选、关键词搜索、跟随开关与清空视图');
  } catch (error) {
    failures.push('交互 /dashboard 日志工作台：' + error.message);
  } finally {
    await context.close();
  }
}

async function checkDashboardRuntimeStatuses(browser, baseUrl, failures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  let watchCalls = 0;
  let streamCalls = 0;
  await page.route('**/api/danmu-watch', route => {
    watchCalls++;
    const disabled = watchCalls > 1;
    return route.fulfill({ json: {
      // 关闭场控判定仍可保持连接。第三次再模拟连接中断且快照残留旧身份。
      enabled: !disabled, connected: watchCalls < 3, realRoomId: '10001',
      liveStatus: 1, danmuCount: 12, scExempt: 0,
      loginMode: disabled ? 'login' : 'anon',
      lastError: disabled ? '监听已暂停' : '',
      lastDanmu: '测试弹幕', aiReply: { sent: 2, lastReply: '测试回复' }
    } });
  });
  await page.route('**/api/health', route => route.fulfill({ json: {
    cookie: { ok: false, msg: '模拟凭据失效' }, panel: { password: true }, uptime: 10
  } }));
  await page.route('**/events', route => {
    streamCalls++;
    return route.abort();
  });
  try {
    await page.goto(baseUrl + '/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#statusBiliWatch b')?.textContent === '已连接');
    await page.waitForFunction(() => document.querySelector('#statusBiliCookie b')?.textContent === '已失效');
    assert.equal(await page.locator('#statusBiliRole b').innerText(), '游客身份');
    assert.equal(await page.locator('#statusBiliRole').getAttribute('data-state'), 'warn');
    assert.equal(await page.locator('#statusBiliCookie').getAttribute('data-state'), 'bad');
    await page.waitForFunction(() => document.querySelector('#statusPanelStream')?.dataset.state === 'warn', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('#statusBiliWatch b')?.textContent === '监听已关闭', { timeout: 10000 });
    assert.equal(await page.locator('#statusBiliWatch').getAttribute('data-state'), 'bad');
    assert.equal(await page.locator('#statusBiliRole b').innerText(), '房管身份');
    assert.equal(await page.locator('#statusBiliRole').getAttribute('data-state'), 'ok');
    await page.evaluate(() => refreshWatch());
    assert.equal(await page.locator('#statusBiliRole b').innerText(), '状态未知');
    assert.equal(await page.locator('#statusBiliRole').getAttribute('data-state'), 'warn');
    assert.equal(await page.locator('#hudLive').innerText(), '未知');
    assert.ok(streamCalls >= 1, 'SSE 应启动并进入断线反馈状态');
    console.log('通过 交互 /dashboard 运行状态：B站监听、游客/房管权限、SSE 断线反馈与 Cookie 失效分离呈现');
  } catch (error) {
    failures.push('交互 /dashboard 运行状态：' + error.message);
  } finally {
    await context.close();
  }
}

async function checkDashboardSettingsSaveFeedback(browser, baseUrl, failures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  let saves = 0;
  await page.route('**/api/settings', async route => {
    if (route.request().method() === 'POST') {
      saves++;
      if (saves === 1) return route.fulfill({ status: 500, json: { success: false, error: '模拟保存失败' } });
      if (saves === 3) return route.abort('failed');
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: {
      enableAutoBan: true, enableWarning: false, enableDanmuWatch: true,
      enableAiReplyAll: true, enableKeywordReply: false, enableLadder: true,
      enableIdleChat: false, enableReplyVeteran: true, enableReplyBoss: false,
      enableAttackGuard: true, enableLiveLearn: false, enableAiReview: true,
      enableUnbanNotice: false, enableDanmuLog: true,
      ladderMinutes: [0, 10, 60, 1440], attackLadderMinutes: [0, 10, 60, 1440],
      roomId: '10001', roomHistory: []
    } });
  });
  await page.route('**/api/danmu-watch', route => route.fulfill({ json: {
    roomId: '10001', roomGeneration: 0, adminQueueGeneration: 0,
    enabled: true, connected: true, loginMode: 'login', realRoomId: '10001',
    liveStatus: 1, danmuCount: 0, scExempt: 0, aiReply: { sent: 0 },
    featureFlags: {
      enableAutoBan: true, enableWarning: false, enableDanmuWatch: true,
      enableAiReplyAll: true, enableKeywordReply: false, enableLadder: true,
      enableIdleChat: false, enableReplyVeteran: true, enableReplyBoss: false,
      enableAttackGuard: true, enableLiveLearn: false, enableAiReview: true,
      enableUnbanNotice: false, enableBanAnnounce: true, enableDanmuLog: true
    }
  } }));
  try {
    await page.goto(baseUrl + '/dashboard', { waitUntil: 'domcontentloaded' });
    await page.locator('#toggleWarning').waitFor({ state: 'attached' });
    await page.locator('#toggleWarning').locator('xpath=ancestor::label').click();
    await page.waitForFunction(() => document.querySelector('#settingsFeedback')?.dataset.state === 'error');
    assert.equal(await page.locator('#toggleWarning').isChecked(), false, '失败后开关必须回滚');
    assert.equal(await page.locator('#toggleWarning').isDisabled(), false, '失败后开关必须恢复可操作');
    assert.match(await page.locator('#settingsFeedback').innerText(), /模拟保存失败/);
    await page.locator('#toggleWarning').locator('xpath=ancestor::label').click();
    await page.waitForFunction(() => document.querySelector('#settingsFeedback')?.dataset.state === 'success');
    assert.equal(await page.locator('#toggleWarning').isChecked(), true, '成功后开关应保留新状态');
    await page.locator('#toggleWarning').locator('xpath=ancestor::label').click();
    await page.waitForFunction(() => document.querySelector('#settingsFeedback')?.dataset.state === 'error');
    assert.equal(await page.locator('#toggleWarning').isChecked(), true, '网络异常后开关必须回滚');
    assert.equal(saves, 3);
    console.log('通过 交互 /dashboard 设置保存反馈：HTTP 失败、网络异常回滚、错误提示、成功确认与开关恢复');
  } catch (error) {
    failures.push('交互 /dashboard 设置保存反馈：' + error.message);
  } finally {
    await context.close();
  }
}

async function checkDashboardTestBanFeedback(browser, baseUrl, failures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  let testBanCalls = 0;
  const scope = { roomId: '10001', roomGeneration: 0 };
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/test-ban' && route.request().method() === 'POST') {
      testBanCalls++;
      if (testBanCalls === 1) {
        await new Promise(resolve => setTimeout(resolve, 180));
        return route.fulfill({ status: 500, json: { ok: false, error: '模拟禁言失败' } });
      }
      if (testBanCalls === 2) return route.abort('failed');
      return route.fulfill({ json: { ok: true, uid: '12345', minutes: 1 } });
    }
    if (url.pathname === '/api/settings') return route.fulfill({ json: {
      enableAutoBan: false, enableWarning: false, enableDanmuWatch: true,
      enableAiReplyAll: false, enableKeywordReply: false, enableLadder: false,
      enableIdleChat: false, enableReplyVeteran: false, enableReplyBoss: false,
      enableAttackGuard: false, enableLiveLearn: false, enableAiReview: false,
      enableUnbanNotice: false, enableDanmuLog: false,
      ladderMinutes: [0, 10, 60, 1440], attackLadderMinutes: [0, 10, 60, 1440],
      roomId: '10001', roomHistory: []
    } });
    if (url.pathname === '/api/danmu-watch') return route.fulfill({ json: {
      ...scope, enabled: true, connected: true, loginMode: 'login', liveStatus: 1, danmuCount: 0
    } });
    if (url.pathname === '/api/health') return route.fulfill({ json: {
      cookie: { ok: true }, panel: { password: false }, uptime: 10
    } });
    if (url.pathname === '/api/bans') return route.fulfill({ json: { ...scope, pending: [], records: [] } });
    if (url.pathname === '/api/violations') return route.fulfill({ json: { list: [] } });
    if (url.pathname === '/api/usage') return route.fulfill({ json: {} });
    if (url.pathname === '/api/words') return route.fulfill({ json: { words: [] } });
    return route.fulfill({ json: {} });
  });
  await page.route('**/events', route => route.abort());
  try {
    await page.goto(baseUrl + '/dashboard', { waitUntil: 'domcontentloaded' });
    await page.locator('#tbBtn:enabled').waitFor();
    await page.locator('#tbUid').fill('12345');
    const button = page.locator('#tbBtn');
    const hint = page.locator('#banHint');

    await button.click();
    assert.equal(await button.isDisabled(), true, '提交期间按钮必须禁用');
    assert.match(await hint.innerText(), /正在提交/);
    await page.waitForFunction(() => document.getElementById('banHint')?.textContent.includes('模拟禁言失败'));
    await page.locator('#tbBtn:enabled').waitFor();
    assert.equal(await button.isDisabled(), false, 'HTTP 失败后按钮必须恢复');

    await button.click();
    await page.waitForFunction(() => document.getElementById('banHint')?.textContent.includes('测试禁言失败'));
    await page.locator('#tbBtn:enabled').waitFor();
    assert.equal(await button.isDisabled(), false, '网络异常后按钮必须恢复');
    assert.match(await hint.innerText(), /Failed|failed|网络|fetch/i);

    await button.click();
    await page.waitForFunction(() => document.getElementById('banHint')?.textContent.includes('已禁言 12345'));
    await page.locator('#tbBtn:enabled').waitFor();
    assert.equal(await button.isDisabled(), false, '成功后按钮必须恢复');
    assert.equal(testBanCalls, 3);
    console.log('通过 交互 /dashboard 测试禁言：提交锁定、HTTP 失败、网络异常与成功反馈');
  } catch (error) {
    failures.push('交互 /dashboard 测试禁言：' + error.message);
  } finally {
    await context.close();
  }
}

async function checkDashboardRoomManagementFeedback(browser, baseUrl, failures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  let writes = 0;
  let roomHistory = [{ id: '10001', name: '当前房间' }, { id: '10002', name: '历史房间' }];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/settings' && route.request().method() === 'POST') {
      writes++;
      if (writes === 1) return route.fulfill({ status: 500, json: { success: false, error: '模拟切换失败' } });
      if (writes === 2) return route.abort('failed');
      if (writes === 3) return route.fulfill({ json: { success: true, roomId: '10001', roomHistory } });
      if (writes === 4) return route.fulfill({ status: 500, json: { success: false, error: '模拟删除失败' } });
      if (writes === 5) return route.fulfill({ json: { success: true, roomId: '10001', roomHistory: [{ id: '10001', name: '当前房间' }] } });
      if (writes === 6) return route.fulfill({ json: { success: true, roomId: '10001', roomHistory: [] } });
    }
    if (url.pathname === '/api/settings') return route.fulfill({ json: {
      enableAutoBan: false, enableWarning: false, enableDanmuWatch: true,
      enableAiReplyAll: false, enableKeywordReply: false, enableLadder: false,
      enableIdleChat: false, enableReplyVeteran: false, enableReplyBoss: false,
      enableAttackGuard: false, enableLiveLearn: false, enableAiReview: false,
      enableUnbanNotice: false, enableDanmuLog: false,
      ladderMinutes: [0, 10, 60, 1440], attackLadderMinutes: [0, 10, 60, 1440],
      roomId: '10001', roomHistory
    } });
    if (url.pathname === '/api/danmu-watch') return route.fulfill({ json: { enabled: true, connected: true, loginMode: 'login', liveStatus: 1, danmuCount: 0 } });
    if (url.pathname === '/api/health') return route.fulfill({ json: { cookie: { ok: true }, panel: { password: false }, uptime: 10 } });
    if (url.pathname === '/api/bans') return route.fulfill({ json: { pending: [], records: [] } });
    if (url.pathname === '/api/violations') return route.fulfill({ json: { list: [] } });
    if (url.pathname === '/api/usage') return route.fulfill({ json: {} });
    if (url.pathname === '/api/words') return route.fulfill({ json: { words: [] } });
    return route.fulfill({ json: {} });
  });
  await page.route('**/events', route => route.abort());
  page.on('dialog', dialog => dialog.accept());
  try {
    await page.goto(baseUrl + '/dashboard', { waitUntil: 'domcontentloaded' });
    await page.locator('#roomBtn').waitFor({ state: 'attached' });
    const button = page.locator('#roomBtn');
    const input = page.locator('#roomInput');
    await input.fill('10003');
    const first = button.click();
    await page.waitForFunction(() => document.getElementById('roomBtn')?.disabled === true);
    await first;
    await page.waitForFunction(() => document.getElementById('roomBtn')?.disabled === false);
    assert.equal(await button.isDisabled(), false, '切换失败后按钮必须恢复');
    assert.equal(await input.isDisabled(), false, '切换失败后输入框必须恢复');
    assert.equal(await page.locator('#roomChips .room-chip:not(.clear)').count(), 2, '切换失败不能清空历史列表');

    await button.click();
    await page.waitForFunction(() => document.getElementById('roomBtn')?.disabled === false);
    assert.equal(await button.isDisabled(), false, '网络失败后按钮必须恢复');
    assert.equal(await page.locator('#roomChips .room-chip:not(.clear)').count(), 2);

    await button.click();
    await page.waitForFunction(() => document.getElementById('roomBtn')?.disabled === false);
    assert.equal(await page.locator('#roomChips .room-chip:not(.clear)').count(), 2);

    await page.locator('#roomChips .room-x').last().click();
    await page.waitForFunction(() => document.getElementById('roomChips')?.getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('#roomChips .room-chip:not(.clear)').count(), 2, '删除失败应保留原列表');
    await page.locator('#roomChips .room-x').last().click();
    await page.waitForFunction(() => document.getElementById('roomChips')?.getAttribute('aria-busy') === 'false' && document.querySelectorAll('#roomChips .room-chip:not(.clear)').length === 1);
    assert.equal(await page.locator('#roomChips .room-chip:not(.clear)').count(), 1, '删除成功应更新列表');

    await page.locator('#roomChips .room-chip.clear').click();
    await page.waitForFunction(() => document.getElementById('roomChips')?.getAttribute('aria-busy') === 'false' && document.querySelectorAll('#roomChips .room-chip:not(.clear)').length === 0);
    assert.equal(await page.locator('#roomChips .room-chip:not(.clear)').count(), 0, '清空成功应移除历史列表');
    assert.equal(writes, 6);
    console.log('通过 交互 /dashboard 房间管理：请求锁定、切换 HTTP/网络失败、删除失败保留、删除与清空成功');
  } catch (error) {
    failures.push('交互 /dashboard 房间管理：' + error.message);
  } finally {
    await context.close();
  }
}

async function checkClipRadar(browser, baseUrl, failures) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  let started = false;
  try {
    await page.route('**/api/clip-radar', route => {
      if (route.request().method() === 'POST') started = true;
      return route.fulfill({ json: started
        ? { state: 'online', port: 19777, active: 3, candidates: 1 } : { state: 'offline' } });
    });
    await page.route('http://localhost:19777/**', route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: '<h1>模拟切片雷达</h1>'
    }));
    await page.goto(baseUrl + '/dashboard', { waitUntil: 'domcontentloaded' });
    await page.locator('#radarBtn').click({ timeout: 5000 });
    await page.locator('#radarStart:enabled').click({ timeout: 5000 });
    const title = page.frameLocator('#radarFrame').locator('h1');
    assert.equal(await title.textContent({ timeout: 5000 }), '模拟切片雷达');
    assert.equal(await page.locator('#radarSummary').innerText(), '3 场活跃 · 1 个候选');
    await page.locator('#radarClose').click();
    await page.waitForFunction(() => !document.querySelector('#radarFrame').hasAttribute('src'));
    assert.ok(await page.locator('.controls').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    assert.equal(await page.locator('#radarDialog').isVisible(), false);
    console.log('通过 交互 /dashboard 切片雷达：启动、数量、嵌入工作区与返回场控（模拟服务）');
  } catch (error) {
    failures.push('交互 /dashboard 切片雷达：' + error.message);
  } finally { await context.close(); }
}

async function runDesktopInteractionChecks(browser, baseUrl, failures) {
  await checkClipRadar(browser, baseUrl, failures);
  await checkDashboardFeatureControls(browser, baseUrl, failures);
  await checkDashboardLogWorkbench(browser, baseUrl, failures);
  await checkDashboardRuntimeStatuses(browser, baseUrl, failures);
  await checkDashboardSettingsSaveFeedback(browser, baseUrl, failures);
  await checkDashboardTestBanFeedback(browser, baseUrl, failures);
  await checkDashboardRoomManagementFeedback(browser, baseUrl, failures);
  // 弹幕流：空状态、实时连接状态、现有记录筛选与清屏均在隔离 API 下验证。
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    let items = [];
    await page.route('**/api/danmu-recent*', route => route.fulfill({ json: { items } }));
    await page.route('**/events/danmu*', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' }));
    try {
      await page.goto(baseUrl + '/danmu', { waitUntil: 'domcontentloaded' });
      await page.locator('#feed .feed-empty').waitFor();
      await page.waitForFunction(() => ['暂时还没有弹幕', '正在建立实时连接', '实时连接暂不可用'].includes(document.querySelector('#feed .feed-empty h2')?.textContent));
      assert.equal(await page.locator('#feed .row').count(), 0);
      assert.match(await page.locator('#feed .feed-empty').innerText(), /等待弹幕|实时连接|实时监听已连接/);

      items = [
        { t: 1797552000000, uid: '101', uname: '普通用户', text: '今晚好开心', isSelf: false },
        { t: 1797552060000, uid: '102', uname: '机器人自己', text: '欢迎来到直播间', isSelf: true },
        { t: 1797552120000, uid: '103', uname: '违规用户', text: 'spamword 测试', violation: true, isSelf: false }
      ];
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('#feed .row').nth(2).waitFor();
      assert.equal(await page.locator('#feed .row').count(), 3);
      await page.locator('#q').fill('违规用户');
      assert.equal(await page.locator('#feed .row').count(), 1);
      assert.match(await page.locator('#feed').innerText(), /spamword/);
      await page.locator('#q').fill('不存在的弹幕');
      assert.equal(await page.locator('#feed .row').count(), 0);
      assert.match(await page.locator('#feed .feed-empty h2').innerText(), /没有匹配的弹幕/);
      await page.locator('#q').fill('');
      await page.locator('#hideBot').check();
      assert.equal(await page.locator('#feed .row').count(), 2);
      await page.locator('#hideBot').uncheck();
      await page.locator('#onlyBad').check();
      assert.equal(await page.locator('#feed .row').count(), 1);
      assert.match(await page.locator('#feed').innerText(), /违规用户/);
      await page.locator('#onlyBad').uncheck();
      await page.locator('#clear').click();
      assert.equal(await page.locator('#feed .row').count(), 0);
      assert.match(await page.locator('#feed .feed-empty h2').innerText(), /当前视图已清空/);
      assert.equal(await page.locator('#cnt').innerText(), '0');
      await page.route('https://i0.hdslb.com/**', route => route.request().url().endsWith('missing.png')
        ? route.abort()
        : route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="14" fill="orange"/></svg>' }));
      const icon = { token: '[赞]', url: 'https://i0.hdslb.com/mock.png' };
      items = [
        { uname: '模拟观众', t: 1, text: '好[赞]呀[赞]', emotes: [icon] },
        { uname: '模拟观众', t: 2, text: '[赞]', emotes: [{ ...icon, large: true }] },
        { uname: '模拟观众', t: 3, text: '[赞]', emotes: [{ ...icon, url: 'https://i0.hdslb.com/missing.png' }] }
      ];
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelectorAll('.row img.emote').length === 3 &&
        Array.from(document.querySelectorAll('.row img.emote')).every(img => img.naturalWidth > 0) &&
        document.querySelector('.row:last-child .text')?.textContent === '[赞]', undefined, { timeout: 5000 });
      assert.equal(await page.locator('.row .sticker').count(), 1);
      assert.equal(await page.locator('.row .text').first().innerText(), '好呀');
      await page.locator('#kind').selectOption('emote');
      assert.equal(await page.locator('.row').count(), 3);
      await page.locator('#kind').selectOption('gift');
      assert.equal(await page.locator('.row').count(), 0);
      await page.locator('#kind').selectOption('');
      await page.locator('#pause').click();
      await page.evaluate(() => {
        for (let i = 0; i < 30; i++) addRow({ t: i, uname: '模拟观众', text: '相同弹幕', guard: 2 });
      });
      assert.equal(await page.locator('#feed').evaluate(el => el.scrollTop), 0);
      assert.equal(await page.locator('.row .guard').last().innerText(), '提督');
      await page.locator('#pause').click();
      assert.ok(await page.locator('#feed').evaluate(el => el.scrollTop > 0));
      await page.locator('.manage').last().press('Enter');
      assert.equal(await page.locator('#mQuote').innerText(), '相同弹幕');
      await page.keyboard.press('Escape');
      console.log('通过 交互 /danmu 空状态：无弹幕提示、历史记录筛选、无匹配反馈与清屏状态（API 已拦截）');
    } catch (error) {
      failures.push('交互 /danmu 空状态：' + error.message);
    } finally {
      await context.close();
    }
  }

  // 词库：模拟 API，验证搜索过滤和批量导入请求体，不写真实词库。
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const posts = [];
    await page.route('**/api/words', async route => {
      if (route.request().method() === 'POST') {
        posts.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true, words: ['广告词', '新词A', '新词B'] } });
      }
      return route.fulfill({ json: { words: ['广告词', '代练', '抽卡'] } });
    });
    await page.route('**/api/attack-words', route => route.fulfill({ json: { words: ['攻击主播'] } }));
    await page.route('**/api/boss-list', route => route.fulfill({ json: { uids: ['1001'] } }));
    try {
      await page.goto(baseUrl + '/words', { waitUntil: 'domcontentloaded' });
      await page.locator('#wordList .tag').first().waitFor();
      await page.locator('#wordSearch').fill('代练');
      assert.equal(await page.locator('#wordList .tag:visible').count(), 1);
      assert.match(await page.locator('#wordList').innerText(), /代练/);
      await page.locator('#wordBatch').fill(['新词A', '新词B'].join(String.fromCharCode(10)));
      await page.locator('#importWords').click();
      await page.waitForFunction(() => document.getElementById('hint').textContent.includes('成功处理 2 条'));
      assert.deepEqual(posts, [{ add: '新词A' }, { add: '新词B' }]);
      console.log('通过 交互 /words：搜索过滤与批量导入（API 已拦截）');
    } catch (error) {
      failures.push('交互 /words：' + error.message);
    } finally {
      await context.close();
    }
  }

  // 存档空状态：无服务器存档时给出开启步骤，并保留本地 XML 导入入口。
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route('**/api/archive/list', route => route.fulfill({ json: { enabled: false, keepDays: 7, list: [] } }));
    await page.route('**/api/words', route => route.fulfill({ json: { words: [] } }));
    try {
      await page.goto(baseUrl + '/archive', { waitUntil: 'domcontentloaded' });
      await page.locator('#archiveEmpty').waitFor({ state: 'visible' });
      assert.match(await page.locator('#archiveEmptyTitle').innerText(), /还没有可分析的弹幕存档/);
      assert.equal(await page.locator('#archiveEmpty .steps li').count(), 3);
      assert.equal(await page.locator('body').evaluate(el => el.classList.contains('archive-empty-state')), true);
      assert.equal(await page.locator('#cards').isVisible(), false);
      assert.equal(await page.locator('.charts').first().isVisible(), false);
      assert.equal(await page.locator('#dateSel').inputValue(), '');
      assert.equal(await page.locator('#archiveEmpty a').getAttribute('href'), '/dashboard');
      const chooserPromise = page.waitForEvent('filechooser');
      await page.locator('#emptyImport').click();
      const chooser = await chooserPromise;
      assert.equal(chooser.isMultiple(), true);
      console.log('通过 交互 /archive 空状态：存档开启指引、空数据收敛与 XML 导入入口');
    } catch (error) {
      failures.push('交互 /archive 空状态：' + error.message);
    } finally {
      await context.close();
    }
  }

  // 存档：用两天的假数据验证日期切换、违规分类和关键词过滤。
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const dates = ['2026-12-18', '2026-12-17'];
    const fixtures = {
      '2026-12-18': [
        { type: 'danmu', t: 1797552000000, uid: '101', uname: '普通用户', text: '今晚好开心', color: 16777215 },
        { type: 'danmu', t: 1797552060000, uid: '102', uname: '违规用户', text: 'spamword 测试', violation: true, color: 16777215 }
      ],
      '2026-12-17': [
        { type: 'danmu', t: 1797465600000, uid: '103', uname: '昨天用户', text: '昨天的弹幕', color: 16777215 }
      ]
    };
    await page.route('**/api/words', route => route.fulfill({ json: { words: ['spamword'] } }));
    await page.route('**/api/archive/**', route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith('/list')) {
        return route.fulfill({ json: { enabled: true, keepDays: 30, list: dates.map(date => ({ date, count: fixtures[date].length, size: 1024 })) } });
      }
      const date = pathname.split('/').pop();
      return route.fulfill({ json: { entries: fixtures[date] || [] } });
    });
    try {
      await page.goto(baseUrl + '/archive', { waitUntil: 'domcontentloaded' });
      await page.locator('#list .item').first().waitFor();
      assert.equal(await page.locator('#list .item').count(), 2);
      await page.locator('.fbtn[data-f="bad"]').click();
      assert.equal(await page.locator('#list .item').count(), 1);
      assert.match(await page.locator('#list').innerText(), /spamword/);
      await page.locator('#q').fill('不存在的内容');
      assert.equal(await page.locator('#list .item').count(), 0);
      await page.locator('#q').fill('');
      await page.locator('#dateSel').selectOption('2026-12-17');
      await page.waitForFunction(() => document.getElementById('hint').textContent.includes('2026-12-17'));
      await page.locator('.fbtn[data-f="all"]').click();
      assert.equal(await page.locator('#list .item').count(), 1);
      assert.match(await page.locator('#list').innerText(), /昨天的弹幕/);
      console.log('通过 交互 /archive：日期切换、违规筛选与关键词搜索（API 已拦截）');
    } catch (error) {
      failures.push('交互 /archive：' + error.message);
    } finally {
      await context.close();
    }
  }

  // 复盘空状态：无报告时说明生成条件，并提供监控面板/存档的明确入口。
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route('**/api/reports', route => route.fulfill({ json: { list: [] } }));
    await page.route('**/api/archive/list', route => route.fulfill({ json: { list: [] } }));
    try {
      await page.goto(baseUrl + '/reports', { waitUntil: 'domcontentloaded' });
      await page.locator('#detail .report-empty').waitFor();
      assert.match(await page.locator('#list .report-empty').innerText(), /暂无复盘/);
      assert.match(await page.locator('#detail .report-empty h2').innerText(), /可回看的复盘/);
      assert.equal(await page.locator('#detail .report-empty .steps li').count(), 3);
      assert.deepEqual(await page.locator('#detail .report-empty .empty-link').evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))), ['/dashboard', '/archive']);
      assert.equal(await page.locator('#dateSel').inputValue(), '');
      assert.match(await page.locator('#dateSel').innerText(), /没有存档/);
      assert.match(await page.locator('#hint').innerText(), /暂无报告/);
      console.log('通过 交互 /reports 空状态：生成步骤、工作区入口与无存档反馈');
    } catch (error) {
      failures.push('交互 /reports 空状态：' + error.message);
    } finally {
      await context.close();
    }
  }

  // 复盘：模拟两场报告，切换列表项并验证详情跟随更新。
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const reports = [
      { id: 'session-1', startAt: 1797552000000, endAt: 1797553800000, durationMin: 30, danmu: 12, users: 4, income: 2, violations: 1, roomTitle: '第一场' },
      { id: 'session-2', startAt: 1797465600000, endAt: 1797467400000, durationMin: 30, danmu: 25, users: 8, income: 5, violations: 0, roomTitle: '第二场' }
    ];
    const detail = id => ({
      startAt: 1797552000000, endAt: 1797553800000, roomId: id === 'session-2' ? 'room-2' : 'room-1',
      durationMin: 30, danmu: id === 'session-2' ? 25 : 12, users: 4, avgPerUser: 3,
      sc: { count: 1, sum: 2 }, gift: { count: 1, sum: 1 }, guard: { count: 0, sum: 0 },
      income: 3, violations: { total: 0, warns: 0, bans: 0 }, usage: { cost: 0.01 },
      hourly: new Array(24).fill(0), topUsers: [], topWords: []
    });
    await page.route('**/api/reports', route => route.fulfill({ json: { list: reports } }));
    await page.route('**/api/reports/*', route => {
      const id = new URL(route.request().url()).pathname.split('/').pop();
      return route.fulfill({ json: detail(id) });
    });
    await page.route('**/api/archive/list', route => route.fulfill({ json: { list: [{ date: '2026-12-18', count: 2, size: 1024 }] } }));
    try {
      await page.goto(baseUrl + '/reports', { waitUntil: 'domcontentloaded' });
      await page.locator('.report-item[data-id="session-1"]').waitFor();
      await page.locator('.report-item[data-id="session-2"]').click();
      await page.waitForFunction(() => document.getElementById('detail').innerText.includes('room-2'));
      assert.equal(await page.locator('.report-item.on').getAttribute('data-id'), 'session-2');
      assert.match(await page.locator('#detail').innerText(), /25/);
      console.log('通过 交互 /reports：场次切换与详情更新（API 已拦截）');
    } catch (error) {
      failures.push('交互 /reports：' + error.message);
    } finally {
      await context.close();
    }
  }

  // 复盘生成：隔离验证成功、防重复、HTTP 失败、网络中断和请求锁恢复。
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    let postCount = 0;
    let stage = '打开报告页';
    let releaseFirst;
    let signalFirstRoute;
    const firstRouteStarted = new Promise(resolve => { signalFirstRoute = resolve; });
    await page.route('**/api/reports/generate', async route => {
      postCount++;
      if (postCount === 1) {
        signalFirstRoute();
        await new Promise(resolve => { releaseFirst = resolve; });
        return route.fulfill({ json: { ok: true, report: { id: '20261218-120000' } } });
      }
      if (postCount === 2) return route.fulfill({ json: { ok: true, existing: true, report: { id: '20261218-120000' } } });
      if (postCount === 3) return route.fulfill({ status: 400, json: { ok: false, error: '存档为空' } });
      return route.abort('failed');
    });
    await page.route('**/api/reports', route => route.fulfill({ json: { list: [
      { id: '20261218-120000', startAt: 1797552000000, durationMin: 30, danmu: 10, users: 3, income: 0, violations: 0, roomTitle: '测试场', reason: '存档 2026-12-18' }
    ] } }));
    await page.route(/\/api\/reports\/\d{8}-\d{6}$/, route => route.fulfill({ json: {
      id: '20261218-120000', startAt: 1797552000000, endAt: 1797553800000, roomId: 'test',
      durationMin: 30, danmu: 10, users: 3, avgPerUser: 3, sc: {count:0,sum:0},
      gift:{count:0,sum:0},guard:{count:0,sum:0},income:0,
      violations:{total:0,warns:0,bans:0},hourly:new Array(24).fill(0),topUsers:[],topWords:[]
    } }));
    await page.route('**/api/archive/list', route => route.fulfill({ json: { list: [{ date: '2026-12-18', count: 10 }] } }));
    try {
      await page.goto(baseUrl + '/reports', { waitUntil: 'domcontentloaded' });
      stage = '等待日期存档选项';
      await page.locator('#dateSel').waitFor();
      await page.waitForFunction(() => document.getElementById('dateSel')?.value === '2026-12-18');
      stage = '点击首次生成';
      const button = page.locator('#genBtn');
      const first = button.click();
      stage = '等待生成按钮锁定';
      await page.waitForFunction(() => document.getElementById('genBtn')?.disabled === true, undefined, { timeout: 8000 });
      stage = '等待生成 API 请求';
      await Promise.race([firstRouteStarted, new Promise((_, reject) => setTimeout(() => reject(new Error('生成 API 路由未命中')), 8000))]);
      assert.equal(await button.innerText(), '生成中...');
      stage = '释放首次生成响应';
      releaseFirst();
      await first;
      stage = '等待首次生成按钮恢复';
      await page.waitForFunction(() => document.getElementById('genBtn')?.disabled === false, undefined, { timeout: 8000 });
      stage = '确认首次生成成功反馈';
      assert.match(await page.locator('#hint').innerText(), /生成成功/);
      stage = '重复生成返回已有报告';
      await button.click();
      await page.waitForFunction(() => document.getElementById('hint').textContent.includes('原报告'), undefined, { timeout: 8000 });
      stage = 'HTTP 失败恢复';
      await button.click();
      await page.waitForFunction(() => document.getElementById('genBtn')?.disabled === false && document.getElementById('hint').textContent.includes('存档为空'), undefined, { timeout: 8000 });
      stage = '网络失败恢复';
      await button.click();
      await page.waitForFunction(() => document.getElementById('genBtn')?.disabled === false && document.getElementById('hint').textContent.includes('网络'), undefined, { timeout: 8000 });
      assert.equal(postCount, 4);
      console.log('通过 交互 /reports 生成：请求锁、防重复报告、HTTP 错误与网络失败恢复（API 已拦截）');
    } catch (error) {
      failures.push('交互 /reports 生成 [' + stage + ', API 请求数=' + postCount + ']：' + error.message);
    } finally {
      await context.close();
    }
  }

  // 弹幕操作：假弹幕打开弹窗，禁言/解禁 POST 都由浏览器路由拦截。
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const actions = [];
    const scope = { roomId: '101', roomGeneration: 3 };
    await page.route('**/api/danmu-recent*', route => route.fulfill({
      json: { ...scope, items: [{ ...scope, t: 1797552000000, uid: '123456', uname: '测试水友', text: '测试弹幕内容', medal: 30, medalName: '鱼鱼猫', isSelf: false }] }
    }));
    await page.route('**/events/danmu*', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' }));
    await page.route('**/api/unban', async route => {
      actions.push({ type: 'unban', body: route.request().postDataJSON() });
      return route.fulfill({ json: { ok: true, uname: '测试水友' } });
    });
    await page.route('**/api/ban', async route => {
      actions.push({ type: 'ban', body: route.request().postDataJSON() });
      return route.fulfill({ json: { ok: true } });
    });
    try {
      await page.goto(baseUrl + '/danmu', { waitUntil: 'domcontentloaded' });
      await page.locator('#feed .row').first().waitFor();
      await page.locator('#feed .row').first().click();
      await page.locator('#mask.on').waitFor();
      assert.match(await page.locator('#mWho').innerText(), /房间 101.*测试水友/);
      await page.locator('#mUnban').click();
      await page.waitForFunction(() => document.getElementById('mTip').textContent.includes('已解禁'));
      await page.locator('#mCancel').click();
      await page.locator('#feed .row').first().click();
      await page.locator('#mask.on button[data-min="1"]').click();
      await page.waitForFunction(() => document.getElementById('mTip').textContent.includes('已禁言'));
      const ids = actions.map(action => action.body.banActionId);
      for (const id of ids) assert.match(id, /^\d+(-\d+){3}$/);
      assert.notEqual(ids[0], ids[1]);
      assert.deepEqual(actions, [
        { type: 'unban', body: { ...scope, banActionId: ids[0], tuid: '123456', uname: '测试水友' } },
        { type: 'ban', body: { ...scope, banActionId: ids[1], uid: '123456', uname: '测试水友', minutes: 1, msg: '测试弹幕内容' } }
      ]);
      console.log('通过 交互 /danmu：操作弹窗、测试禁言与解禁（API 已拦截）');
    } catch (error) {
      failures.push('交互 /danmu：' + error.message);
    } finally {
      await context.close();
    }
  }
}

module.exports = { runDesktopInteractionChecks, checkDashboardTestBanFeedback };
