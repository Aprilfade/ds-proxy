'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

// 沿异步调用链传递期限，保留宿主原有的回调参数。报告可在关闭前先进入此作用域。
const drainScope = new AsyncLocalStorage();

// 查询可能在关停前开始，等到真正写入时才知道绑定了哪个期限。
const deadlineChecks = new WeakMap();
function getDeadlineCheck(signal) {
  return deadlineChecks.get(signal);
}

function createDrainController(check) {
  const controller = new AbortController();
  deadlineChecks.set(controller.signal, check);
  return controller;
}

// AbortSignal.any 只转发已触发的中止。计时器迟到时也要能检查内外两层期限。
function combineDrainSignals(parent, signal) {
  if (!parent || parent === signal) return signal;
  const combined = AbortSignal.any([parent, signal]);
  const outer = getDeadlineCheck(parent);
  const inner = getDeadlineCheck(signal);
  if (outer && inner) deadlineChecks.set(combined, () => { outer(); inner(); });
  else if (outer || inner) deadlineChecks.set(combined, outer || inner);
  return combined;
}

// 超出 Node 计时器范围会被当成 1 ms。
const MAX_TIMER_MS = 0x7fffffff;

// 退出时整个操作共用一个期限。超时只停止等待和后续调度，不能撤回已发出的写入。
function createDrainDeadline(options = {}) {
  const setTimer = options.setTimeout || setTimeout;
  const clearTimer = options.clearTimeout || clearTimeout;
  const ms = options.timeoutMs;
  const timeoutMs = Number.isFinite(ms) && ms >= 0 && ms <= MAX_TIMER_MS ? ms : 5000;
  const now = options.now || (() => performance.now());
  function readTime() {
    try {
      const time = now();
      if (Number.isFinite(time)) return time;
    } catch {}
    return null;
  }
  const start = readTime();
  const expiresAt = start === null ? null : start + timeoutMs;
  let remaining = timeoutMs;
  const controller = createDrainController(() => deadline.expireIfDue());
  const { promise: expired, resolve } = Promise.withResolvers();
  let cleared = false;
  function expire() {
    if (cleared) return;
    controller.abort();
    resolve(false);
  }
  let timer, setupError = null;
  if (expiresAt === null) {
    setupError = 'clock_unavailable';
    expire();
  } else {
    try {
      timer = setTimer(expire, timeoutMs);
    } catch {
      setupError = 'timer_creation_failed';
      expire();
    }
  }
  const deadline = {
    signal: controller.signal, expired, setupError, expiresAt,
    // 任务回调可能先于已到期的计时器运行。零预算仍由首轮计时器裁决。
    expireIfDue() {
      if (!cleared && timeoutMs > 0 && !controller.signal.aborted && this.remainingMs() === 0) expire();
    },
    remainingMs() {
      if (controller.signal.aborted) return 0;
      const time = readTime();
      // 回拨不能补回已用预算。采样失败时报告未知，仍由原计时器控制截止。
      if (time === null) return null;
      remaining = Math.max(0, Math.min(remaining, expiresAt - time));
      return remaining;
    },
    clear() {
      if (cleared) return;
      cleared = true;
      deadlineChecks.delete(controller.signal);
      if (timer === undefined) return;
      try { clearTimer(timer); } catch {
        // 清理失败也不能覆盖工作结果，尽量避免残留的期限阻止退出。
        try { timer?.unref?.(); } catch {}
      }
    }
  };
  return deadline;
}

async function withDrainTimeout(run, options = {}, onExpire) {
  // 借用统一关闭的期限时，只有创建方负责回收计时器。
  const shared = options.deadline;
  const deadline = shared || createDrainDeadline(options);
  // 回调内可能再启动一次恢复。内层可以提前结束，不能越过外层期限。
  const signal = combineDrainSignals(drainScope.getStore(), deadline.signal);
  let abort;
  try {
    if (signal.aborted) {
      onExpire?.();
      return false;
    }
    let expired = deadline.expired;
    if (signal !== deadline.signal || onExpire) {
      expired = new Promise(resolve => {
        abort = () => { onExpire?.(); resolve(false); };
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    // 恢复投递前可主动检查计时器是否已逾期。外部借用的期限可能只提供中止通知。
    const checkDeadline = getDeadlineCheck(signal) ?? deadline.expireIfDue?.bind(deadline);
    return await Promise.race([expired, drainScope.run(signal, run, signal, checkDeadline, deadline)]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    if (!shared) deadline.clear();
  }
}

module.exports = { MAX_TIMER_MS, createDrainController, createDrainDeadline, withDrainTimeout,
  drainScope, combineDrainSignals, getDeadlineCheck };
