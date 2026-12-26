'use strict';

function summarizeAdminQueue(queue, currentTask, now = Date.now()) {
  const pending = Array.isArray(queue) ? queue : [];
  const critical = pending.filter(item => item && item.critical);
  const oldest = pending.reduce((value, item) => {
    const enqueuedAt = Number(item && item.enqueuedAt);
    return Number.isFinite(enqueuedAt) && enqueuedAt > 0
      ? Math.min(value, enqueuedAt) : value;
  }, Infinity);
  const currentStartedAt = Number(currentTask && currentTask.startedAt);
  return {
    pendingTotal: pending.length,
    pendingCritical: critical.length,
    pendingInteraction: pending.length - critical.length,
    oldestWaitMs: oldest === Infinity ? 0 : Math.max(0, now - oldest),
    currentLabel: currentTask && currentTask.label ? String(currentTask.label) : null,
    currentRunMs: Number.isFinite(currentStartedAt) && currentStartedAt > 0
      ? Math.max(0, now - currentStartedAt) : 0,
    pending: pending.slice(0, 20).map(item => ({
      label: String(item && item.label || 'unknown'),
      critical: !!(item && item.critical),
      waitMs: Number.isFinite(Number(item && item.enqueuedAt)) && Number(item.enqueuedAt) > 0
        ? Math.max(0, now - Number(item.enqueuedAt)) : 0
    }))
  };
}

module.exports = { summarizeAdminQueue };
