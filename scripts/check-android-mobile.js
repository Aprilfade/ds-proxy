'use strict';

const assert = require('node:assert/strict');
const { devices } = require('playwright');

async function runAndroidMobileChecks(browser, baseUrl, failures) {
  const fixture = [
    { t: 1797552000000, uid: '2001', uname: 'Android测试用户', text: '这是用于验证 Android Chrome 换行和触控操作的模拟弹幕内容。', medal: 30, medalName: '鱼鱼猫' },
    { t: 1797552060000, uid: '2002', uname: '超长昵称测试用户测试用户', text: '第二条模拟弹幕，用来确认小屏幕下时间、昵称、粉丝牌和正文不会造成横向溢出。', medal: 25, medalName: '鱼鱼猫' }
  ];
  const viewports = [
    { name: '360x800', width: 360, height: 800 },
    { name: '393x873', width: 393, height: 873 },
    { name: '412x915', width: 412, height: 915 },
    { name: '800x360-landscape', width: 800, height: 360 }
  ];

  for (const viewport of viewports) {
    const context = await browser.newContext({
      ...devices['Pixel 7'],
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 2.75,
      isMobile: true,
      hasTouch: true
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const actions = [];

    await page.route('**/api/danmu-recent*', route => route.fulfill({ json: { items: fixture } }));
    await page.route('**/api/danmu-watch', route => route.fulfill({ json: { realRoomId: '31511973' } }));
    await page.route('**/events/danmu', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' }));
    await page.route('**/api/unban', async route => {
      actions.push({ type: 'unban', body: route.request().postDataJSON() });
      return route.fulfill({ json: { ok: true, uname: 'Android测试用户' } });
    });
    await page.route('**/api/bans*', route => route.fulfill({ json: { records: [], pending: [] } }));
    await page.route('**/api/ban', async route => {
      actions.push({ type: 'ban', body: route.request().postDataJSON() });
      return route.fulfill({ json: { ok: true } });
    });

    try {
      const response = await page.goto(baseUrl + '/mobile', { waitUntil: 'domcontentloaded' });
      assert(response && response.ok(), '手机页 HTTP 响应失败');
      await page.locator('#feed .row').first().waitFor();
      const layout = await page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        bodyHeight: document.body.clientHeight,
        feedHeight: document.getElementById('feed').clientHeight,
        rowHeight: document.querySelector('#feed .row').getBoundingClientRect().height
      }));
      assert(layout.scrollWidth <= layout.width + 1, '手机页面发生横向溢出：' + layout.scrollWidth + ' > ' + layout.width);
      assert(layout.feedHeight > 100, '弹幕区域高度不足');
      assert(layout.rowHeight >= 44, '弹幕行触控高度不足 44px');

      await page.locator('#feed .row').first().tap();
      await page.locator('#mask.on').waitFor();
      const modal = await page.locator('.box').evaluate(el => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      });
      assert(modal.left >= 0 && modal.right <= viewport.width + 1, '操作弹窗超出屏幕左右边界');
      assert(modal.top >= 0 && modal.bottom <= viewport.height + 1, '操作弹窗超出屏幕上下边界');

      const minButtonHeight = viewport.width <= 600 ? 48 : 44;
      const buttonHeights = await page.locator('.box button').evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().height));
      assert(buttonHeights.every(height => height >= minButtonHeight), '操作按钮触控高度不足：' + buttonHeights.join(','));

      await page.locator('#mUnban').tap();
      await page.waitForFunction(() => document.getElementById('mTip').textContent.includes('已解禁'));
      assert.equal(actions.length, 1, '解禁请求次数异常');
      assert.equal(actions[0].body.tuid, '2001', '解禁 UID 不正确');

      await page.screenshot({
        path: require('node:path').join(__dirname, '..', 'mobile-screenshots', 'android-' + viewport.name + '.png'),
        fullPage: true
      });
      assert.equal(pageErrors.length, 0, '页面 JavaScript 异常：' + pageErrors.join('; '));
      console.log('通过 Android Chrome 模拟 ' + viewport.name + ' | 页面宽度 ' + layout.width + 'px，弹幕行 ' + Math.round(layout.rowHeight) + 'px');
    } catch (error) {
      failures.push('Android Chrome ' + viewport.name + '：' + error.message);
    } finally {
      await context.close();
    }
  }
}

module.exports = { runAndroidMobileChecks };
