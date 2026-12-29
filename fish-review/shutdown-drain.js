'use strict';

const { createDrainDeadline, drainScope, combineDrainSignals } = require('./drain-timeout');
const { persistCheckpointWithRetry } = require('./shutdown-checkpoint');

// 宿主已把首次退出信号传给 bindShutdown。按信号找到所属的排空，不混用不同宿主。
const recoveryObservers = new WeakMap();

// 正常结束也要停用旧发送方，但不能把成功关停的公共信号标为超时。
function getRecoverySignal(signal) {
  return recoveryObservers.get(signal)?.signal ?? signal;
}

function registerRecovery(signal, work) {
  return recoveryObservers.get(signal)?.track?.(work);
}

// 附加收尾函数按顺序启动，共用本次期限和首个退出信号。
function createShutdownDrain(reportRetry, persist, options = {}, extraDrains = {}) {
  const tasks = [
    ['report', deadline => reportRetry.close({ deadline })],
    ...Object.entries(extraDrains),
    ['checkpoint', deadline => persistCheckpointWithRetry(persist, { ...options, deadline })]
  ];
  const steps = Object.fromEntries(tasks.map(([name]) => [name, 'idle']));
  const status = { phase: 'idle', reason: null, expiresAt: null, remainingMs: null };
  let closing, active;

  // 每次返回独立快照，不暴露错误正文、任务内容或可操作的计时器。
  function getStatus() {
    return {
      ...status, remainingMs: active ? active.remainingMs() : status.remainingMs,
      steps: { ...steps },
      timedOutSteps: Object.keys(steps).filter(name => steps[name] === 'timed_out')
    };
  }

  async function drain(signal) {
    const deadline = createDrainDeadline(options);
    active = deadline;
    status.phase = 'draining';
    status.expiresAt = deadline.expiresAt;

    // 先记录截止时仍在等待的分支，避免随后返回的 false 抹掉超时原因。
    function onAbort() {
      status.phase = deadline.setupError ? 'failed' : 'timed_out';
      status.reason = deadline.setupError || 'deadline_exceeded';
      for (const name of Object.keys(steps)) {
        if (steps[name] === 'running') steps[name] = 'timed_out';
        else if (steps[name] === 'idle') steps[name] = 'aborted';
      }
    }
    if (deadline.signal.aborted) onAbort();
    else deadline.signal.addEventListener('abort', onAbort, { once: true });

    async function run([name, start]) {
      if (!deadline.signal.aborted) steps[name] = 'running';
      let ok = false;
      try {
        ok = (await drainScope.run(deadline.signal, start, deadline, signal)) === true;
      } catch {
        // 单路抛错或拒绝仍等待其余分支。
      }
      // 已独立开始的关闭可能沿用自己的 Promise，结算前仍须核对首次退出期限。
      deadline.expireIfDue();
      if (!deadline.signal.aborted) steps[name] = ok ? 'succeeded' : 'failed';
      return ok;
    }

    // 各发送方可在排空入口分别绑定。只等待显式启动的恢复，不自动重放检查点。
    const recoveries = [];
    let waiting = 0, recovered = true;
    async function trackRecovery(work) {
      steps.recovery = 'running';
      waiting++;
      let ok = false;
      try { ok = await work; } catch {
        // 单次恢复拒绝时保留失败，其他恢复仍按首次期限排空。
      }
      deadline.expireIfDue();
      if (!ok) recovered = false;
      if (--waiting === 0 && !deadline.signal.aborted) {
        steps.recovery = recovered ? 'succeeded' : 'failed';
      }
    }
    const finished = new AbortController();
    recoveryObservers.set(deadline.signal, {
      signal: combineDrainSignals(finished.signal, deadline.signal),
      track(work) {
        recoveries.push(trackRecovery(work));
        return () => deadline.expireIfDue();
      }
    });

    try {
      const results = await Promise.race([deadline.expired, Promise.all(tasks.map(run))]);
      // 等待期间也可能登记新恢复。末次检查和停用发送方之间不能再让出执行权。
      while (!deadline.signal.aborted && recoveries.length) {
        await Promise.race([deadline.expired, Promise.all(recoveries.splice(0))]);
      }
      if (deadline.signal.aborted) return false;
      const ok = recovered && results.every(Boolean);
      status.phase = ok ? 'succeeded' : 'failed';
      if (!ok) status.reason = 'step_failed';
      return ok;
    } finally {
      // 迟到的绑定也只能取得已结束的信号，释放对本次排空任务的引用。
      recoveryObservers.set(deadline.signal, { signal: finished.signal });
      finished.abort();
      deadline.signal.removeEventListener('abort', onAbort);
      status.remainingMs = deadline.remainingMs();
      active = null;
      deadline.clear();
    }
  }

  function close(signal) {
    if (closing) return closing;
    // 保存函数可能同步重入 close，调用前先登记同一个 Promise。
    const { promise, resolve } = Promise.withResolvers();
    closing = promise;
    resolve(drain(signal));
    return closing;
  }

  close.getStatus = getStatus;
  return close;
}

module.exports = { createShutdownDrain, registerRecovery, getRecoverySignal };
