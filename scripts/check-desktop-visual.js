'use strict';

const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { runDesktopInteractionChecks } = require('./check-desktop-interactions');
const { runAndroidMobileChecks } = require('./check-android-mobile');

const port = Number(process.env.PORT || 9980);
const baseUrl = `http://127.0.0.1:${port}`;
const routes = [
  ['/dashboard', '鱼鱼猫代理监控'],
  ['/danmu', '弹幕流'],
  ['/words', '词库管理'],
  ['/archive', '弹幕存档'],
  ['/reports', '复盘报告']
];
const viewports = [
  { name: '1920x1080', width: 1920, height: 1080 },
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1280x720', width: 1280, height: 720 }
];

async function waitForServer(child) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null) throw new Error(`应用提前退出，exitCode=${child.exitCode}`);
    try {
      const response = await fetch(baseUrl + '/dashboard');
      if (response.ok) return;
    } catch {}
    await delay(500);
  }
  throw new Error('等待本地演练服务器启动超时');
}

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'proxy-fix.js')], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      HTTPS_PORT: '0',
      PROXY_DRY_RUN: '1',
      UI_SMOKE_TEST: '1',
      DEBUG_DANMU: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverOutput = '';
  server.stdout.on('data', chunk => { serverOutput += chunk.toString(); });
  server.stderr.on('data', chunk => { serverOutput += chunk.toString(); });

  let browser;
  let failures = [];
  fs.mkdirSync(path.join(__dirname, '..', 'desktop-screenshots'), { recursive: true });
  fs.mkdirSync(path.join(__dirname, '..', 'mobile-screenshots'), { recursive: true });
  try {
    await waitForServer(server);
    browser = await chromium.launch({ headless: true });
    for (const viewport of viewports) {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
      for (const [route, expectedTitle] of routes) {
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        const response = await page.goto(baseUrl + route, { waitUntil: 'domcontentloaded', timeout: 20000 });
        if (!response || !response.ok()) failures.push(`${viewport.name} ${route}: HTTP ${response ? response.status() : 'no response'}`);
        // SSE connections remain open; wait for rendering rather than network idle.
        await page.locator('body').waitFor({ state: 'visible' });
        await page.waitForTimeout(750);
        const title = await page.title();
        if (!title || !title.includes(expectedTitle)) failures.push(`${viewport.name} ${route}: 页面标题异常（${title}）`);
        const layout = await page.evaluate(() => ({
          viewportWidth: document.documentElement.clientWidth,
          documentWidth: document.documentElement.scrollWidth,
          bodyHeight: document.body.scrollHeight,
          bodyWidth: document.body.scrollWidth,
          hasMainContent: !!document.body.innerText.trim()
        }));
        if (layout.documentWidth > layout.viewportWidth + 2) {
          failures.push(`${viewport.name} ${route}: 页面横向溢出 ${layout.documentWidth}px > ${layout.viewportWidth}px`);
        }
        if (!layout.hasMainContent || layout.bodyHeight < 100) failures.push(`${viewport.name} ${route}: 页面主体内容缺失`);
        if (route === '/dashboard') {
          const overview = await page.evaluate(() => {
            const items = document.querySelectorAll('.status-pill, .metric, .telemetry-panel, .controls .switch-label');
            return {
              metrics: document.querySelectorAll('.metric').length,
              switches: document.querySelectorAll('.controls .switch-label').length,
              visible: [...items].every(item => {
                const box = item.getBoundingClientRect();
                return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight &&
                  box.left >= 0 && box.right <= innerWidth && item.scrollWidth <= item.clientWidth + 1;
              })
            };
          });
          if (!overview.visible || overview.metrics !== 4 || overview.switches !== 14) {
            failures.push(viewport.name + ' /dashboard: 首屏状态、指标、趋势或开关显示不完整');
          }
          const workspace = await page.locator('.command-grid').evaluate(el => ({
            columns: new Set([...el.querySelectorAll(':scope > .command-column')].map(node => Math.round(node.getBoundingClientRect().left))).size,
            labels: [...el.querySelectorAll(':scope > .command-column')].map(node => node.getAttribute('aria-label')),
            logsColumnStart: getComputedStyle(el.querySelector('[aria-label="实时运行日志"]')).gridColumnStart,
            logsColumnEnd: getComputedStyle(el.querySelector('[aria-label="实时运行日志"]')).gridColumnEnd
          }));
          const expectedColumns = viewport.width > 1350 ? 3 : viewport.width > 1050 ? 2 : 1;
          if (workspace.columns !== expectedColumns) failures.push(`${viewport.name} /dashboard: 工作区列数错误（${workspace.columns}，预期 ${expectedColumns}）`);
          if (JSON.stringify(workspace.labels) !== JSON.stringify(['直播与房间管理', '场控与策略', '实时运行日志'])) failures.push(`${viewport.name} /dashboard: 工作区分区或顺序错误`);
          const controlLayout = await page.locator('.controls .control-group').evaluateAll(groups => groups.map(group => {
            const items = [...group.querySelectorAll('.switch-label')];
            const firstRowTops = new Set(items.map(item => Math.round(item.getBoundingClientRect().top)));
            const lastItem = items.reduce((last, item) => !last || item.getBoundingClientRect().bottom > last.getBoundingClientRect().bottom ? item : last, null);
            const groupRect = group.getBoundingClientRect();
            return {
              columns: new Set(items.map(item => Math.round(item.getBoundingClientRect().left))).size,
              height: groupRect.height,
              contentBottom: lastItem ? lastItem.getBoundingClientRect().bottom - groupRect.top : 0,
              itemCount: items.length,
              rowCount: firstRowTops.size
            };
          }));
          const expectedControlColumns = [1, 2, 1];
          for (const [index, group] of controlLayout.entries()) {
            if (group.columns !== expectedControlColumns[index]) failures.push(`${viewport.name} /dashboard: 第 ${index + 1} 个功能组列数错误（${group.columns}，预期 ${expectedControlColumns[index]}）`);
            if (group.height - group.contentBottom > 28) failures.push(`${viewport.name} /dashboard: 第 ${index + 1} 个功能组存在异常底部空白（${Math.round(group.height - group.contentBottom)}px）`);
            if (group.itemCount === 0 || group.rowCount < 1) failures.push(`${viewport.name} /dashboard: 功能开关组内容缺失`);
          }
          const settingsFeedback = await page.locator('#settingsFeedback').evaluate(el => ({
            insideLabel: !!el.closest('label'),
            insideControls: !!el.closest('.controls'),
            rawAttributeLeak: document.body.innerText.includes('a-hidden="true">已关闭'),
            runtimeStatusInsideControls: !!document.querySelector('.controls .runtime-status'),
            runtimeStatusPresent: document.querySelectorAll('.runtime-status .status-pill').length === 4,
            visible: getComputedStyle(el).display !== 'none'
          }));
          if (settingsFeedback.insideLabel || !settingsFeedback.insideControls) failures.push(`${viewport.name} /dashboard: 设置反馈必须位于功能开关容器内且不能嵌套在 label 中`);
          if (settingsFeedback.rawAttributeLeak) failures.push(`${viewport.name} /dashboard: 页面存在未闭合的开关状态 HTML 片段`);
          if (settingsFeedback.runtimeStatusInsideControls || !settingsFeedback.runtimeStatusPresent) failures.push(`${viewport.name} /dashboard: 系统连接状态必须独立于功能开关并保留四项状态`);
          if (settingsFeedback.visible) failures.push(`${viewport.name} /dashboard: 空设置反馈不应默认显示`);
          const identityValue = await page.locator('#loginMode').evaluate(el => getComputedStyle(el).whiteSpace);
          if (identityValue !== 'nowrap') failures.push(`${viewport.name} /dashboard: 监听身份指标不应折行`);
          if (viewport.width <= 1350 && viewport.width > 1050 && !(workspace.logsColumnStart === '1' && workspace.logsColumnEnd === '-1')) failures.push(`${viewport.name} /dashboard: 中等桌面日志区未横跨双列`);
        }
        if (['/dashboard', '/danmu', '/archive', '/reports', '/words'].includes(route)) {
          const nav = page.locator('nav[aria-label="工作区导航"]');
          const links = await nav.locator('a').evaluateAll(nodes => nodes.map(node => ({ href: node.getAttribute('href'), current: node.getAttribute('aria-current') })));
          const expected = ['/dashboard', '/danmu', '/archive', '/reports', '/words'];
          const active = links.filter(link => link.current === 'page').map(link => link.href);
          if (JSON.stringify(links.map(link => link.href)) !== JSON.stringify(expected)) failures.push(`${viewport.name} ${route}: 工作区导航顺序或入口不完整`);
          if (JSON.stringify(active) !== JSON.stringify([route])) failures.push(`${viewport.name} ${route}: 当前工作区状态不正确`);
        }

        if (pageErrors.length) failures.push(`${viewport.name} ${route}: JS 异常 ${pageErrors.join('; ')}`);
        const shotName = `${route.slice(1)}-${viewport.name}.png`;
        await page.screenshot({ path: path.join(__dirname, '..', 'desktop-screenshots', shotName), fullPage: true });

        // Keyboard navigation must expose a visible focus indicator.
        await page.keyboard.press('Tab');
        const focus = await page.evaluate(() => {
          const active = document.activeElement;
          const style = active ? getComputedStyle(active) : null;
          return {
            tag: active && active.tagName,
            outlineStyle: style && style.outlineStyle,
            outlineWidth: style && style.outlineWidth
          };
        });
        if (!focus.tag || focus.outlineStyle === 'none' || parseFloat(focus.outlineWidth) < 1) {
          failures.push(viewport.name + ' ' + route + ': 键盘焦点不可见 (' +
            (focus.tag || 'none') + ' / ' + focus.outlineStyle + ' / ' + focus.outlineWidth + ')');
        }
        if (route === '/dashboard') {
          for (const id of ['roomInput', 'logSearch']) {
            await page.locator('.jump a[href="#' + id + '"]').press('Enter');
            const focused = await page.locator('#' + id).evaluate(input => document.activeElement === input);
            if (!focused) failures.push(viewport.name + ' /dashboard: 快捷入口未聚焦 ' + id);
          }
          // 使用页面内的模拟计数，验证空态和采样更新，不发送弹幕。
          const trend = await page.evaluate(() => {
            const room = document.getElementById('roomId');
            room.textContent = 'test-room';
            sampleTelemetry();
            const empty = document.querySelector('.plot-empty');
            const initial = empty.offsetHeight > 0;
            const count = document.getElementById('danmuCount');
            count.textContent = String(Number(count.textContent) + 3);
            sampleTelemetry();
            return initial && !empty.offsetHeight && document.getElementById('trendDanmu').textContent === '+3';
          });
          if (!trend) failures.push(viewport.name + ' /dashboard: 趋势空态或增量更新异常');
        }
        console.log(`${failures.length ? '检查' : '通过'} ${viewport.name} ${route} | ${layout.documentWidth}x${layout.bodyHeight}`);
        await page.close();
      }
      await context.close();
    }
    await runDesktopInteractionChecks(browser, baseUrl, failures);
    await runAndroidMobileChecks(browser, baseUrl, failures);
  } catch (error) {
    failures.push(error.stack || error.message);
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
    await Promise.race([new Promise(resolve => server.once('exit', resolve)), delay(3000)]);
  }

  if (failures.length) {
    console.error('\n桌面浏览器测试失败：\n- ' + failures.join('\n- '));
    if (serverOutput) console.error('\n服务器日志：\n' + serverOutput.slice(-6000));
    process.exitCode = 1;
  } else {
    console.log(`\n✓ ${routes.length * viewports.length} 个页面/视口组合通过 Chromium 冒烟检查。`);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
