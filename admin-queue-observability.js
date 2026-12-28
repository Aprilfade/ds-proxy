'use strict';

// 面板只读计数和耗时，不构建含任务标签的退出诊断。互动可能比关键任务等得更久。
function adminQueueStatus(queue, currentTask, now = Date.now(), generation) {
  // 数据异常时仅省略本次队列快照，保留监听响应，让首页显示“数据不可用”。
  const validTime = value => Number.isSafeInteger(value) && value >= 0;
  if (!Array.isArray(queue) || !validTime(now)) return;
  // 按入队时的场次统计，旧任务从排队转为执行也不会出现在新场次。
  if (generation !== undefined && currentTask?.generation !== generation) currentTask = null;
  if (currentTask != null && (typeof currentTask.critical !== 'boolean' || !validTime(currentTask.startedAt))) return;
  let pendingCritical = 0;
  let pendingInteraction = 0;
  let oldestCriticalWaitMs = 0;
  for (const item of queue) {
    if (!item) return;
    if (generation !== undefined && item.generation !== generation) continue;
    if (typeof item.critical !== 'boolean') return;
    if (!item.critical) {
      pendingInteraction++;
      continue;
    }
    if (!validTime(item.enqueuedAt)) return;
    pendingCritical++;
    oldestCriticalWaitMs = Math.max(oldestCriticalWaitMs, now - item.enqueuedAt);
  }
  return {
    pendingCritical,
    pendingInteraction,
    oldestCriticalWaitMs,
    running: !!currentTask,
    currentCritical: !!currentTask?.critical,
    currentRunMs: currentTask ? Math.max(0, now - currentTask.startedAt) : 0
  };
}

function summarizeAdminQueue(queue, currentTask, now = Date.now()) {
  const pending = Array.isArray(queue) ? queue : [];
  const critical = pending.filter(item => item && item.critical);
  // 与首页快照一致，零是有效时间，缺失的时间不能转成零。
  const elapsed = at => Number.isSafeInteger(at) && at >= 0 ? Math.max(0, now - at) : 0;
  return {
    pendingTotal: pending.length,
    pendingCritical: critical.length,
    pendingInteraction: pending.length - critical.length,
    oldestWaitMs: pending.reduce((max, item) => Math.max(max, elapsed(item?.enqueuedAt)), 0),
    currentLabel: currentTask && currentTask.label ? String(currentTask.label) : null,
    currentRunMs: elapsed(currentTask?.startedAt),
    pending: pending.slice(0, 20).map(item => ({
      label: String(item && item.label || 'unknown'),
      critical: !!(item && item.critical),
      waitMs: elapsed(item?.enqueuedAt)
    }))
  };
}

module.exports = { adminQueueStatus, summarizeAdminQueue };
