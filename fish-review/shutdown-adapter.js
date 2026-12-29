'use strict';

const { createShutdownDrain } = require('./shutdown-drain');

// 每个入口创建一次，所有退出信号直接调用返回的函数，保留同一个 Promise。
function createShutdownAdapter({ reportRetry, persist, stopAccepting, drainQueue }, options = {}) {
  if (typeof reportRetry?.close !== 'function' || typeof persist !== 'function' ||
      typeof stopAccepting !== 'function' || typeof drainQueue !== 'function') {
    throw new TypeError('需要报告关闭、检查点保存、停止接收和队列排空函数');
  }

  const queueFailures = [];
  let readTasks, finalTasks = null;

  // 未提供队列观察接口时返回 null，区别于已排空。每次只复制可公开的字段。
  function queueSnapshot() {
    try {
      const tasks = readTasks ? readTasks() : finalTasks;
      if (!tasks) return null;
      // 状态查询是同步的，不能等待诊断，也不能遗留未处理的拒绝。
      if (typeof tasks.then === 'function') {
        Promise.resolve(tasks).catch(() => {});
        return null;
      }
      const describe = ({ taskId, label, critical }) => {
        if (!Number.isSafeInteger(taskId) || typeof critical !== 'boolean' || typeof label !== 'string') {
          throw new TypeError('队列任务标识无效');
        }
        return { taskId, label: critical ? label : 'interaction', critical };
      };
      return {
        running: tasks.running ? describe(tasks.running) : null,
        waiting: Array.from(tasks.waiting, describe)
      };
    } catch {
      return null;
    }
  }

  const shutdown = createShutdownDrain(reportRetry, persist, options, {
    // 入口须同步停止接收。即使此钩子抛错，仍启动队列排空和最终保存。
    stopAccepting: async (_, signal) => (await stopAccepting(signal)) !== false,
    // 队列按剩余毫秒数排空。建计时器失败时传零，只做超时清理。
    async queue(deadline) {
      let active = true;
      function finishQueue() {
        if (!active) return;
        active = false;
        finalTasks = queueSnapshot();
        readTasks = null;
      }
      try {
        const ok = await drainQueue(deadline.remainingMs() ?? 0, {
          signal: deadline.signal, expiresAt: deadline.expiresAt, expired: deadline.expired,
          observeQueue(read) {
            if (!active || deadline.signal.aborted || readTasks) return;
            readTasks = read;
            deadline.signal.addEventListener('abort', finishQueue, { once: true });
          },
          onTaskFailure({ taskId, label, reason }) {
            if (!active || deadline.signal.aborted) return;
            queueFailures.push({ taskId, label, reason });
          }
        });
        return ok === true && queueFailures.length === 0;
      } finally {
        deadline.signal.removeEventListener('abort', finishQueue);
        finishQueue();
        deadline.expireIfDue();
      }
    }
  });
  const getStatus = shutdown.getStatus;
  shutdown.getStatus = () => ({
    ...getStatus(), queueTasks: queueSnapshot(), queueFailures: queueFailures.map(item => ({ ...item }))
  });
  return shutdown;
}

module.exports = { createShutdownAdapter };
