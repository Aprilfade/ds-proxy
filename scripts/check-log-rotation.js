#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MAX_PROXY_LOG_BYTES, truncateLogIfNeeded } = require('./log-rotation');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-log-test-'));
const file = path.join(dir, 'proxy-run.log');

try {
  assert.equal(truncateLogIfNeeded(file), false, '日志文件不存在时不应报错');
  fs.writeFileSync(file, Buffer.alloc(MAX_PROXY_LOG_BYTES, 65));
  assert.equal(truncateLogIfNeeded(file), false, '未超过 5MB 时不应截断');
  assert.equal(fs.statSync(file).size, MAX_PROXY_LOG_BYTES);

  fs.appendFileSync(file, 'overflow');
  assert.equal(truncateLogIfNeeded(file), true, '超过 5MB 时应执行截断');
  assert.equal(fs.statSync(file).size, 0, '截断后文件应保留为空文件');
  assert.equal(truncateLogIfNeeded(file), false, '截断后再次检查不应重复处理');

  console.log('✓ 日志轮转阈值、原位截断和缺失文件处理均通过。');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
