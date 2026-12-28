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

async function readEmbedPolicy(port, parentPort, isCurrent) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      !Number.isInteger(parentPort) || parentPort < 1 || parentPort > 65535 ||
      port === parentPort) return false;
  const hosts = [
    ['localhost', LOOPBACK_HOST],
    [LOOPBACK_HOST, 'localhost']
  ];
  const probe = ([requestHost, parentHost]) => new Promise(resolve => {
    const req = http.get({
      hostname: LOOPBACK_HOST, port, path: '/', agent: false,
      headers: { Host: requestHost + ':' + port, 'X-Clip-Radar-Probe': '1' },
      signal: AbortSignal.timeout(2500)
    }, res => {
      const policy = String(res.headers['content-security-policy'] || '');
      res.resume();
      resolve(res.statusCode === 200 && policy === 'frame-ancestors http://' + parentHost + ':' + parentPort);
    });
    req.on('error', () => resolve(false));
  });
  // The caller gets one flag for both parent hosts, so both mappings must work.
  if (!await probe(hosts[0]) || !isCurrent()) return false;
  return await probe(hosts[1]) && isCurrent();
}

const LOOPBACK_HOST = '127.0.0.1';

function launch(script, args, onExit) {
  // 雷达独立保存候选和执行切割，场控重启不应打断它。
  const cwd = path.dirname(script);
  const log = fs.openSync(path.join(cwd, 'radar-run.log'), 'a');
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(process.execPath, [script, ...args], {
        cwd, detached: true, windowsHide: true, stdio: ['ignore', log, log]
      });
      child.once('error', reject);
      child.once('exit', onExit);
      child.once('spawn', () => { child.unref(); resolve(); });
    } finally { fs.closeSync(log); }
  });
}

function createClipRadar({ root, disabled, servicePort, probe = readState, start }) {
  const dir = path.join(root, 'clipboard');
  const script = path.join(dir, 'clip-watch.js');
  let pending;
  const launches = new Map();
  // A child can remain online after its startup cooldown has expired.
  const childAttempts = new Map();
  let onlineTarget = null;

  function readTarget() {
    if (disabled || !fs.existsSync(script)) return { state: 'absent' };
    const config = path.join(dir, 'clipboard.config.json');
    let port = 9961;
    try {
      if (fs.existsSync(config)) {
        const data = JSON.parse(fs.readFileSync(config, 'utf8').replace(/^\uFEFF/, ''));
        if (!data || typeof data !== 'object' || Array.isArray(data)) return { state: 'config' };
        port = Number(data.port ?? port);
        // The integration is intentionally limited to a loopback radar.
        // Do not report a LAN or wildcard listener as an online local service.
        if (data.host === '0.0.0.0' && port === 9961 && port !== servicePort)
          return { state: 'standalone' };
        if (data.host !== undefined && data.host !== LOOPBACK_HOST) return { state: 'config' };
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535 || port === servicePort)
        return { state: 'config' };
    } catch { return { state: 'config' }; }
    return { port };
  }

  async function check(request) {
    const { port } = request;
    try {
      const data = await probe(port);
      // A child exit or configuration change invalidates the result and permission to start.
      if (pending !== request) return { state: request.exited ? 'offline' : 'config' };
      if (!Array.isArray(data?.rooms) || !Array.isArray(data.candidates) || !Number.isFinite(data.now)) {
        onlineTarget = null;
        return { state: 'conflict' };
      }
      // Keep identity across healthy refreshes, but never reuse it after A -> B -> A.
      onlineTarget ??= { port, attempt: request.probeAttempt };
      return {
        state: 'online', port, active: data.rooms.filter(room => room?.live).length,
        candidates: data.candidates.length
      };
    } catch (error) {
      if (pending !== request) return { state: request.exited ? 'offline' : 'config' };
      onlineTarget = null;
      // 超时、响应异常和其他服务占用不代表端口空闲。
      if (error.code !== 'ECONNREFUSED') return { state: 'conflict' };
      const now = Date.now();
      // Keep each port's cooldown across A -> B -> A, without a background timer.
      for (const [targetPort, launch] of launches) {
        if (now - launch.at >= 10000) launches.delete(targetPort);
      }
      if (launches.has(port)) return { state: 'starting' };
      if (!request.ensure) return { state: 'offline' };
      // A delayed exit of the previous child must not cancel the new launch.
      request.probeAttempt = undefined;
      const attempt = { at: now };
      launches.set(port, attempt);
      // Only a radar started by this adapter knows the parent listener.
      const args = Number.isInteger(servicePort) && servicePort > 0 && servicePort <= 65535
        ? ['--radar-parent-port=' + servicePort] : [];
      // The child may read a different configuration after spawn. Keep the cooldown's target.
      args.push('--radar-target-port=' + port);
      let state = 'starting';
      const clearAttempt = () => {
        // A late exit or launch failure must not clear a newer attempt on this port.
        if (launches.get(port) === attempt) launches.delete(port);
        if (childAttempts.get(port) === attempt) childAttempts.delete(port);
        if (onlineTarget?.attempt === attempt) onlineTarget = null;
        if (pending?.probeAttempt === attempt) {
          pending.exited = true;
          pending = null;
        }
        state = 'offline';
      };
      try {
        if (start === undefined) {
          childAttempts.set(port, attempt);
          await launch(script, args, clearAttempt);
        } else await start(script, ...args);
      } catch { clearAttempt(); }
      return { state: pending === request ? state : 'config' };
    }
  }
  const radar = (ensure = false) => {
    const target = readTarget();
    if (target.port && pending?.port === target.port) {
      if (ensure) pending.ensure = true;
      return pending.promise;
    }
    if (onlineTarget?.port !== target.port) onlineTarget = null;
    if (!target.port) {
      pending = null;
      return Promise.resolve(target);
    }
    const request = { port: target.port, ensure, probeAttempt: childAttempts.get(target.port) };
    pending = request;
    request.promise = check(request).finally(() => {
      if (pending === request) pending = null;
    });
    return request.promise;
  };
  radar.embeddable = async () => {
    const target = onlineTarget;
    if (pending || !target || !Number.isInteger(servicePort)) return false;
    return readEmbedPolicy(target.port, servicePort, () => onlineTarget === target);
  };
  radar.panelStatus = async (ensure = false) => {
    // Retry a lost target once, without starting it.
    for (let pass = 0; pass < 2; pass++) {
      const status = await radar(pass === 0 && ensure);
      if (status.state === 'standalone') {
        try {
          const data = await probe(9961);
          if (readTarget().state === 'standalone' && Array.isArray(data?.rooms) &&
              Array.isArray(data.candidates) && Number.isFinite(data.now))
            return { state: 'standalone', embeddable: false };
        } catch {}
        return { state: 'standaloneOffline' };
      }
      if (status.state !== 'online') return status;
      const target = onlineTarget;
      if (!target || target.port !== status.port) break;
      const embeddable = await radar.embeddable();
      if (embeddable && onlineTarget === target) return { ...status, embeddable };
      if (readTarget().port !== status.port) break;
      if (onlineTarget !== target) continue;

      // A child exit can arrive after its last healthy reply. Confirm the
      // standalone service before exposing a link, even if the target still matches.
      const latest = await radar(false);
      if (latest.state !== 'online') return latest;
      if (onlineTarget !== target || latest.port !== status.port || readTarget().port !== status.port) break;
      return { ...latest, embeddable: false };
    }
    return { state: 'config' };
  };
  return radar;
}

module.exports = { createClipRadar };
