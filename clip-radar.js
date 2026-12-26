'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

function readState(port) {
  return new Promise((resolve, reject) => {
    // 固定回环地址，不带面板凭据，不跟随重定向。
    const req = http.get({
      hostname: '127.0.0.1', port, path: '/api/state', agent: false,
      signal: AbortSignal.timeout(2500)
    }, res => {
      const chunks = [];
      let length = 0;
      res.on('error', reject);
      if (res.statusCode !== 200) return res.destroy(new Error('unexpected status'));
      res.on('data', chunk => {
        length += chunk.length;
        if (length > 4 * 1024 * 1024) return res.destroy(new Error('oversize'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
  });
}

function launch(script) {
  // 雷达独立保存候选和执行切割，场控重启不应打断它。
  const cwd = path.dirname(script);
  const log = fs.openSync(path.join(cwd, 'radar-run.log'), 'a');
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(process.execPath, [script], {
        cwd, detached: true, windowsHide: true, stdio: ['ignore', log, log]
      });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    } finally { fs.closeSync(log); }
  });
}

function createClipRadar({ root, disabled, servicePort, probe = readState, start = launch }) {
  const dir = path.join(root, 'clipboard');
  const script = path.join(dir, 'clip-watch.js');
  let pending;
  let lastLaunch = 0;

  async function check(ensure) {
    if (disabled || !fs.existsSync(script)) return { state: 'absent' };
    const config = path.join(dir, 'clipboard.config.json');
    let port = 9961;
    try {
      if (fs.existsSync(config)) {
        const data = JSON.parse(fs.readFileSync(config, 'utf8').replace(/^\uFEFF/, ''));
        port = Number(data.port ?? port);
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535 || port === servicePort)
        return { state: 'config' };
    } catch { return { state: 'config' }; }
    try {
      const data = await probe(port);
      if (!Array.isArray(data?.rooms) || !Array.isArray(data.candidates) || !Number.isFinite(data.now))
        return { state: 'conflict' };
      return {
        state: 'online', port, active: data.rooms.filter(room => room?.live).length,
        candidates: data.candidates.length
      };
    } catch (error) {
      // 超时、响应异常和其他服务占用不代表端口空闲。
      if (error.code !== 'ECONNREFUSED') return { state: 'conflict' };
      if (Date.now() - lastLaunch < 10000) return { state: 'starting' };
      if (!ensure) return { state: 'offline' };
      lastLaunch = Date.now();
      try { await start(script); return { state: 'starting' }; }
      catch { lastLaunch = 0; return { state: 'offline' }; }
    }
  }
  return (ensure = false) => {
    if (!pending) pending = check(ensure).finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { createClipRadar };
