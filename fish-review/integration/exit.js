'use strict';

const { createShutdownAdapter } = require('../shutdown-adapter');
const { createDrainDeadline, drainScope } = require('../drain-timeout');
const { persistCheckpointWithRetry } = require('../shutdown-checkpoint');

const DESKTOP_MS = 30_000;
const SERVICE_MS = DESKTOP_MS - 1_000;
const DRAIN_MS = SERVICE_MS - 5_000;

// 每个服务实例只接一条专用控制管道。宿主负责把 done 的数值交给桌面。
function createExitAdapter({ input, queue, reportRetry, recovery, persist, savePending, stopAccepting },
  { now = () => performance.now() } = {}) {
  if ([input?.on, input?.off, input?.resume, queue?.drainCriticalAdminQueueOnShutdown,
    recovery?.bindShutdown, recovery?.snapshot, persist, savePending, now].some(fn => typeof fn !== 'function') ||
    (stopAccepting !== undefined && typeof stopAccepting !== 'function')) {
    throw new TypeError('需要可读控制管道、队列、恢复实例、检查点回调和清单保存回调');
  }

  const { promise: done, resolve } = Promise.withResolvers();
  const status = { phase: 'idle', trigger: null, inputError: false, save: 'idle',
    pendingCount: null, expiresAt: null, exitCode: null };
  let snapshot = null;
  const shutdown = createShutdownAdapter({
    reportRetry,
    stopAccepting(trigger) {
      queue.shutdownRequested = true;
      return stopAccepting?.(trigger);
    },
    drainQueue(ms, limit) {
      recovery.bindShutdown(limit.signal);
      return queue.drainCriticalAdminQueueOnShutdown(ms, limit);
    },
    persist: async () => (await persist()) === true
  }, { now, timeoutMs: DRAIN_MS });

  async function run(trigger) {
    // 清单使用从首次关闭开始计算的独立总期限。队列超时后仍有机会保存。
    const service = createDrainDeadline({ timeoutMs: SERVICE_MS, now });
    status.expiresAt = service.expiresAt;
    let drained = false;
    try {
      drained = await shutdown(trigger);
      status.phase = 'saving';
      status.save = 'running';
      const text = recovery.snapshot();
      const data = JSON.parse(text);
      if (data.version !== 1 || !Array.isArray(data.pending)) throw new Error('无效待发清单');
      snapshot = text;
      status.pendingCount = data.pending.length;
      // 即使部分任务失败也要保存。只写一份固定文本，不覆盖业务检查点。
      const saved = await persistCheckpointWithRetry(
        async () => (await savePending(text, { signal: service.signal, expiresAt: service.expiresAt })) === true,
        { deadline: service, maxAttempts: 1 }
      );
      status.save = saved ? 'succeeded' : 'failed';
    } catch {
      status.save = 'failed';
    } finally {
      service.expireIfDue();
      if (service.signal.aborted && !service.setupError) status.save = 'timed_out';
      service.clear();
      input.off('end', onEnd);
      input.off('close', onClose);
      input.off('error', onError);
    }
    const timeout = status.save === 'timed_out' || shutdown.getStatus().phase === 'timed_out';
    const ok = drained && !status.inputError && status.save === 'succeeded' && status.pendingCount === 0;
    status.exitCode = timeout ? 2 : ok ? 0 : 1;
    status.phase = timeout ? 'timed_out' : ok ? 'succeeded' : 'failed';
    return status.exitCode;
  }

  function start(trigger) {
    if (status.phase === 'idle') {
      status.phase = 'draining';
      status.trigger = trigger;
      // 事件也可能在恢复回调中同步触发，最终落盘不能继承即将中止的恢复期限。
      resolve(drainScope.run(undefined, run, trigger));
    }
    return done;
  }
  function onEnd() { start('end'); }
  function onClose() { start('close'); }
  function onError() { status.inputError = true; start('error'); }

  input.on('error', onError);
  input.on('end', onEnd);
  input.on('close', onClose);
  if (input.errored) onError();
  else if (input.readableEnded) onEnd();
  else if (input.closed || input.destroyed) onClose();
  else input.resume();

  return {
    done,
    close: () => start('manual'),
    getStatus: () => ({ ...status, drain: shutdown.getStatus() }),
    getPendingSnapshot: () => snapshot
  };
}

module.exports = { createExitAdapter, DESKTOP_MS, SERVICE_MS, DRAIN_MS };
