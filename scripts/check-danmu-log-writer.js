'use strict';

const assert = require('node:assert/strict');
const { createBoundedDanmuLogWriter } = require('../danmu-log-writer');

const writes = [];
const writer = createBoundedDanmuLogWriter({
  maxPending: 3,
  appendFileSync(file, data) { writes.push({ file, data }); }
});
assert.equal(writer.append('day-a.jsonl', '{"n":1}\n'), true);
assert.equal(writer.append('day-a.jsonl', '{"n":2}\n'), true);
assert.equal(writer.pendingCount, 2);
assert.equal(writer.append('day-a.jsonl', '{"n":3}\n'), true);
assert.equal(writer.pendingCount, 0);
assert.deepEqual(writes, [{ file: 'day-a.jsonl', data: '{"n":1}\n{"n":2}\n{"n":3}\n' }]);

writer.append('day-a.jsonl', '{"n":4}\n');
writer.append('day-b.jsonl', '{"n":5}\n');
assert.equal(writer.flush(), true);
assert.deepEqual(writes.slice(1), [
  { file: 'day-a.jsonl', data: '{"n":4}\n' },
  { file: 'day-b.jsonl', data: '{"n":5}\n' }
]);

let fail = true;
const errors = [];
const failing = createBoundedDanmuLogWriter({
  maxPending: 2,
  appendFileSync() { if (fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); },
  onError(error) { errors.push(error.code); }
});
failing.append('day.jsonl', '{"n":1}\n');
assert.equal(failing.append('day.jsonl', '{"n":2}\n'), false);
assert.equal(failing.pendingCount, 1);
assert.equal(failing.lastError.code, 'ENOSPC');
assert.deepEqual(errors, ['ENOSPC']);
fail = false;
assert.equal(failing.flush(), true);
assert.equal(failing.pendingCount, 0);
assert.equal(failing.lastError, null);

console.log('✓ 弹幕存档写入器：有界缓冲、顺序批量写入、失败保留与恢复');
