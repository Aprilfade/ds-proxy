'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const port = Number(process.env.DEBUG_ROUTE_TEST_PORT || 9982);
const baseUrl = 'http://127.0.0.1:' + port;

async function waitForServer(child) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error('测试服务提前退出，exitCode=' + child.exitCode);
    try {
      const response = await fetch(baseUrl + '/api/settings');
      if (response.ok) return;
    } catch {}
    await delay(250);
  }
  throw new Error('等待调试接口隔离测试服务启动超时');
}

(async () => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'proxy-fix.js')], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      HTTPS_PORT: '0',
      PROXY_DRY_RUN: '0',
      DEBUG_DANMU: '1',
      UI_INTEGRATION_TEST: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });

  try {
    await waitForServer(child);
    for (const route of ['/debug/danmu', '/debug/sc', '/debug/send']) {
      const response = await fetch(baseUrl + route, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '隔离测试，不应触发任何动作' })
      });
      assert.equal(response.status, 404, route + ' 在非演练模式下必须不可用');
    }
    assert(output.includes('隔离模式已启用'), '隔离测试服务没有启用外部副作用保护');
    console.log('✓ 安全：DEBUG_DANMU=1 且 PROXY_DRY_RUN=0 时，三个 /debug/* 接口均返回 404');
    console.log('✓ 安全：调试接口隔离测试未连接 B 站、未发送弹幕、未执行禁言');
  } catch (error) {
    console.error('调试接口隔离测试失败：' + (error.stack || error.message));
    if (output) console.error('测试服务日志：\\n' + output.slice(-8000));
    process.exitCode = 1;
  } finally {
    child.kill('SIGTERM');
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(3000)]);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
