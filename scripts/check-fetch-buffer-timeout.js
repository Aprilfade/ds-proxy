'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { fetchBufferWithTimeout } = require('../scripts/fetch-buffer-timeout');

(async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/slow-headers') {
      setTimeout(() => { res.writeHead(200); res.end('late'); }, 250);
      return;
    }
    if (req.url === '/slow-body') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('partial');
      setTimeout(() => res.end('-late'), 250);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('complete');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const normal = await fetchBufferWithTimeout(base + '/ok', {}, 500);
    assert.equal(normal.response.status, 200);
    assert.equal(normal.buffer.toString(), 'complete');

    await assert.rejects(
      fetchBufferWithTimeout(base + '/slow-headers', {}, 60),
      error => error && error.name === 'AbortError'
    );
    await assert.rejects(
      fetchBufferWithTimeout(base + '/slow-body', {}, 60),
      error => error && error.name === 'AbortError'
    );

    const external = new AbortController();
    const pending = fetchBufferWithTimeout(base + '/slow-body', { signal: external.signal }, 1000);
    setTimeout(() => external.abort(), 30);
    await assert.rejects(pending, error => error && error.name === 'AbortError');

    console.log('✓ AI 请求超时：正常响应、慢响应头、慢响应体与外部取消均通过');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
