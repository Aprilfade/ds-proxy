'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createClipRadar } = require('../clip-radar');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fish-radar-'));
  const dir = path.join(root, 'clipboard');
  const config = path.join(dir, 'clipboard.config.json');
  let launches = 0;
  const options = { root, servicePort: 9960,
    probe: async () => { throw Object.assign(new Error(), { code: 'ECONNREFUSED' }); },
    start: async file => { assert.equal(file, path.join(dir, 'clip-watch.js')); launches++; }
  };
  try {
    assert.equal((await createClipRadar(options)(true)).state, 'absent');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'clip-watch.js'), '');
    assert.equal((await createClipRadar({ ...options, disabled: true })(true)).state, 'absent');
    fs.writeFileSync(config, '{');
    assert.equal((await createClipRadar(options)(true)).state, 'config');
    fs.writeFileSync(config, '{"port":9960}');
    assert.equal((await createClipRadar(options)(true)).state, 'config');
    fs.writeFileSync(config, '{"port":9961,"host":"0.0.0.0"}');
    assert.deepEqual(await createClipRadar(options)(true), { state: 'standalone' });
    assert.deepEqual(await createClipRadar(options).panelStatus(true), { state: 'standaloneOffline' });
    const lan = createClipRadar({ ...options, probe: async () => ({ rooms: [], candidates: [], now: 1 }) });
    assert.deepEqual(await lan.panelStatus(true), { state: 'standalone', embeddable: false });
    assert.equal(launches, 0);
    fs.writeFileSync(config, '{"port":19777}');
    const existing = createClipRadar({ ...options, probe: async port => {
      assert.equal(port, 19777);
      return { rooms: [{ live: true, entries: ['private'] }, { live: false }], now: 1,
        candidates: [{ path: 'local' }], recDir: 'local' };
    } });
    assert.deepEqual(await existing(true), { state: 'online', port: 19777, active: 1, candidates: 1 });
    for (const probe of [async () => ({}), async () => { throw new Error('timeout'); }]) {
      assert.equal((await createClipRadar({ ...options, probe })(true)).state, 'conflict');
    }
    const ensure = createClipRadar(options);
    assert.equal((await ensure()).state, 'offline');
    assert.equal(launches, 0);
    await Promise.all([ensure(true), ensure(true)]);
    await ensure(true);
    assert.equal(launches, 1);
    console.log('✓ 切片雷达：隔离、配置、已有实例复用、状态脱敏、超时与并发启动');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
