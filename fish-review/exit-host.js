'use strict';

const { DESKTOP_MS, SERVICE_MS, DRAIN_MS } = require('./integration/exit');

function bindExit(input, shutdown, onError) {
  let started = false;

  async function report(error) {
    try { await onError(error); } catch {
      // 诊断失败不能阻断关停，也不能让事件监听器产生未处理的拒绝。
    }
  }

  async function start(inputError) {
    if (started) return;
    started = true;
    if (inputError) report(inputError);
    try {
      await shutdown('SIGTERM');
    } catch (error) {
      await report(error);
    }
  }

  // 保留 error 监听，避免 EOF 后迟到的管道错误成为未捕获异常。
  input.on('error', start);
  input.on('end', () => start());
  input.on('close', () => start());
  if (input.errored || input.readableEnded || input.closed || input.destroyed) {
    start(input.errored);
    return;
  }
  try { input.resume(); } catch (error) { start(error); }
}

function createBudget(now = () => performance.now()) {
  function readTime() {
    try {
      const time = now();
      if (Number.isFinite(time)) return time;
    } catch {}
    return null;
  }

  const start = readTime();
  let left = start === null ? 0 : DRAIN_MS;
  return function remaining(capMs = DRAIN_MS) {
    if (left === 0) return 0;
    const time = readTime();
    // 回拨不能补回已用时间，单次等待上限也不能扣减后续等待的余额。
    left = time === null ? 0 : Math.max(0, Math.min(left, DRAIN_MS - (time - start)));
    return typeof capMs === 'number' && capMs > 0 ? Math.min(left, capMs) : 0;
  };
}

module.exports = { bindExit, createBudget, DESKTOP_MS, SERVICE_MS, DRAIN_MS };
