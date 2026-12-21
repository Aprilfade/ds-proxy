'use strict';

/**
 * Fetch and fully consume a response under one timeout budget.
 * The timer intentionally remains active while the response body is read,
 * not merely until response headers arrive.
 */
async function fetchBufferWithTimeout(url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const externalSignal = options.signal;
  let externalAbort;
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else {
      externalAbort = () => controller.abort(externalSignal.reason);
      externalSignal.addEventListener('abort', externalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(new Error('上游请求超时')), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const buffer = Buffer.from(await response.arrayBuffer());
    return { response, buffer };
  } finally {
    clearTimeout(timer);
    if (externalSignal && externalAbort) externalSignal.removeEventListener('abort', externalAbort);
  }
}

module.exports = { fetchBufferWithTimeout };
