'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const port = Number(process.env.PORT || 9987);
const baseUrl = 'http://127.0.0.1:' + port;
const testPassword = 'isolated-panel-test-password';
const testProxyApiKey = 'isolated-proxy-api-test-key';
async function waitForServer(child) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error('测试服务提前退出，exitCode=' + child.exitCode);
    try { if ((await fetch(baseUrl + '/api/settings')).status === 401) return; } catch {}
    await delay(250);
  }
  throw new Error('等待面板认证测试服务启动超时');
}
(async () => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'proxy-fix.js')], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), HTTPS_PORT: '0', PROXY_DRY_RUN: '1', UI_INTEGRATION_TEST: '1', UI_TEST_PANEL_PASSWORD: testPassword, PROXY_API_KEY: testProxyApiKey },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  try {
    await waitForServer(child);
    const login = password => fetch(baseUrl + '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password })
    });
    const success = await login(testPassword);
    assert.equal(success.status, 200, '正确密码应登录成功');
    assert.deepEqual(await success.json(), { ok: true });
    const cookie = success.headers.get('set-cookie') || '';
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.doesNotMatch(cookie, /; Secure(?:;|$)/i, 'HTTP 测试不应声明 Secure');
    const token = cookie.match(/panel_token=([^;]+)/)?.[1] || '';
    assert.match(token, /^[a-f0-9]{64}$/, '会话令牌应为 256 位随机值的十六进制表示');

    const changed = await fetch(baseUrl + '/api/panel/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'panel_token=' + token },
      body: JSON.stringify({ password: 'rotated-panel-test-password' })
    });
    assert.equal(changed.status, 200, '已登录用户应能修改面板密码');
    const newCookie = changed.headers.get('set-cookie') || '';
    assert.match(newCookie, /panel_token=([a-f0-9]{64})/);
    assert.notEqual(newCookie.match(/panel_token=([^;]+)/)?.[1], token, '修改密码后会话令牌必须轮换');
    assert.equal((await fetch(baseUrl + '/api/settings', { headers: { cookie: 'panel_token=' + token } })).status, 401, '旧令牌必须失效');
    assert.equal((await fetch(baseUrl + '/api/settings', { headers: { cookie: newCookie.split(';')[0] } })).status, 200, '新令牌应能访问受保护 API');

    const panelCookie = newCookie.split(';')[0];
    const settingsPost = headers => fetch(baseUrl + '/api/settings', {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: panelCookie, ...headers }, body: JSON.stringify({})
    });
    assert.equal((await settingsPost({ origin: 'https://attacker.example' })).status, 403, '跨站 Origin 必须被拒绝');
    assert.equal((await settingsPost({ origin: 'http://localhost.evil.test' })).status, 403, '同站不同源 Origin 必须被拒绝');
    assert.equal((await settingsPost({ 'sec-fetch-site': 'cross-site' })).status, 403, 'Fetch Metadata 标记为 cross-site 时必须拒绝');
    assert.equal((await settingsPost({ 'sec-fetch-site': 'same-site' })).status, 403, 'Fetch Metadata 标记为 same-site 时必须拒绝');
    assert.equal((await settingsPost({ origin: baseUrl })).status, 200, '同源 Origin 应允许');
    assert.equal((await settingsPost({ referer: baseUrl + '/dashboard' })).status, 200, '无 Origin 时同源 Referer 应允许');
    assert.equal((await settingsPost({ referer: 'https://attacker.example/steal' })).status, 403, '无 Origin 时跨源 Referer 必须拒绝');
    assert.equal((await settingsPost({ 'content-type': 'application/x-www-form-urlencoded' })).status, 403, '缺少来源头的简单表单请求必须拒绝');
    assert.equal((await settingsPost({})).status, 200, '不发送浏览器来源头的 JSON 客户端应保持兼容');

    for (let attempt = 1; attempt <= 5; attempt++) {
      assert.equal((await login('wrong-password-' + attempt)).status, 403, '错误密码应返回 403');
    }
    const limited = await login(testPassword);
    assert.equal(limited.status, 429, '达到失败上限后应限流');
    assert(Number(limited.headers.get('retry-after')) > 0, '限流响应必须提供 Retry-After');

    for (const endpoint of ['/v1/chat/completions', '/chat/completions']) {
      const noKey = await fetch(baseUrl + endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [] }) });
      assert.equal(noKey.status, 401, endpoint + ' 缺少 Bearer Key 必须拒绝');
      const wrongKey = await fetch(baseUrl + endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-key' }, body: JSON.stringify({ messages: [] }) });
      assert.equal(wrongKey.status, 401, endpoint + ' 错误 Bearer Key 必须拒绝');
      const panelCookieOnly = await fetch(baseUrl + endpoint, { method: 'POST', headers: { 'content-type': 'application/json', cookie: newCookie.split(';')[0] }, body: JSON.stringify({ messages: [] }) });
      assert.equal(panelCookieOnly.status, 401, endpoint + ' 面板 Cookie 不能替代 API Key');
      const accepted = await fetch(baseUrl + endpoint, { headers: { authorization: 'Bearer ' + testProxyApiKey } });
      assert.equal(accepted.status, 404, endpoint + ' 正确 Bearer Key 应通过认证中间件（GET 方法本身未注册）');
    }

    console.log('✓ 代理 API：两个兼容路由均拒绝缺失/错误密钥与面板 Cookie，并接受正确 Bearer Key');
    console.log('✓ 面板认证：正确密码登录与 HttpOnly / SameSite Cookie 属性通过');
    console.log('✓ 面板认证：五次失败后限流与 Retry-After 通过');
    console.log('✓ 安全：独立进程临时密码；未读取或写入真实运行时配置、密钥或 Cookie。');
  } catch (error) {
    console.error('面板认证测试失败：' + (error.stack || error.message));
    if (output) console.error('测试服务日志：\n' + output.slice(-8000));
    process.exitCode = 1;
  } finally {
    child.kill('SIGTERM');
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(3000)]);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
