'use strict';

async function persistCheckpointWithRetry(persist, options = {}) {
  if (typeof persist !== 'function') throw new TypeError('persist 必须是函数');
  const maxAttempts = Number.isInteger(options.maxAttempts) && options.maxAttempts > 0
    ? options.maxAttempts : 4;
  const delaysMs = Array.isArray(options.delaysMs) ? options.delaysMs : [250, 500, 1000];
  const wait = options.wait || ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (persist()) return true;
    } catch (error) {
      if (attempt === maxAttempts) return false;
    }
    if (attempt < maxAttempts) {
      const delay = Number.isFinite(delaysMs[attempt - 1]) && delaysMs[attempt - 1] >= 0
        ? delaysMs[attempt - 1] : 250;
      await wait(delay);
    }
  }
  return false;
}

module.exports = { persistCheckpointWithRetry };
