'use strict';

// 只运行原页面的合并函数。输入、文件解析和渲染都由匿名内存样本替代。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function reproduce() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'archive.html'), 'utf8');
  const start = html.indexOf('async function handleFiles(');
  const end = html.indexOf('function renderMeta()', start);
  assert.ok(start >= 0 && end > start, '需要重新核对存档页函数边界');
  const files = [
    [[1, 1, 0], [1, 2, 60], [1, 3, 61]],
    [[1, 1, 0], [1, 1, 0], [2, 1, 120]]
  ].map((rows, index) => ({ name: String(index), text: async () => JSON.stringify(rows) }));
  const context = {
    files, hint: {}, renderAll() {}, setTimeout: fn => fn(),
    parseJsonl: data => ({
      entries: JSON.parse(data).map(([sessionId, eventId, second]) => ({
        sessionId, eventId, t: second * 1000
      }))
    })
  };
  await vm.runInNewContext(html.slice(start, end) + '\nhandleFiles(files)', context);
  const merged = Array.from(context.entries);
  const first = merged.filter(e => e.sessionId === 1);
  const minutes = rows => [0, 1].map(m => rows.filter(e => Math.floor(e.t / 60000) === m).length);
  const unique = rows => [...new Map(rows.map(e => [e.sessionId + '/' + e.eventId, e])).values()];
  assert.equal(merged.length, 6);
  assert.equal(unique(merged).length, 4);
  assert.deepEqual(minutes(first), [3, 2]);
  assert.deepEqual(minutes(unique(first)), [1, 2]);
  console.log('合成基线通过　合并 6 行，独立事件 4 次，第一场分钟分布 [3,2] → [1,2]');
}

reproduce().catch(() => {
  console.error('合成基线未通过，请核对原页面及其合并语义');
  process.exitCode = 1;
});
