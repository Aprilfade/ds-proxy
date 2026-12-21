'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const helperStart = source.indexOf('async function awaitCurrentWsAttempt(');
const helperEnd = source.indexOf('\n}', helperStart) + 2;
assert.ok(helperStart >= 0 && helperEnd > helperStart,
  '必须定义带连接代次保护的异步等待函数');
const helperSource = source.slice(helperStart, helperEnd);
const awaitCurrentWsAttempt = new vm.Script('(' + helperSource + ')').runInNewContext({});

(async () => {
  const staleError = new Error('旧连接准备失败');
  const staleFailure = await awaitCurrentWsAttempt(
    Promise.reject(staleError), () => false
  );
  assert.equal(staleFailure, null,
    '过期连接尝试的异步失败必须被丢弃，不能传播到重连调度');

  const currentError = new Error('当前连接准备失败');
  await assert.rejects(
    awaitCurrentWsAttempt(Promise.reject(currentError), () => true),
    error => error === currentError,
    '当前连接尝试的异步失败必须继续传播'
  );

  assert.equal(await awaitCurrentWsAttempt(Promise.resolve('stale'), () => false), null,
    '过期连接尝试的成功结果也必须丢弃');
  assert.equal(await awaitCurrentWsAttempt(Promise.resolve('current'), () => true), 'current',
    '当前连接尝试的成功结果应正常返回');

  const start = source.indexOf('async function connectDanmuWs()');
  const end = source.indexOf('async function startDanmuWatch()', start);
  assert.ok(start >= 0 && end > start, '必须定位 connectDanmuWs 实现');
  const connect = source.slice(start, end);
  assert.match(connect, /awaitCurrentWsAttempt\(resolveRoom\(\), isCurrentAttempt\)/,
    'resolveRoom reject 必须受连接尝试代次保护');
  assert.match(connect, /awaitCurrentWsAttempt\(fetchDanmuInfo\(realRoomId, useLogin\), isCurrentAttempt\)/,
    'fetchDanmuInfo reject 必须受连接尝试代次保护');
  assert.equal((connect.match(/if \(!isCurrentAttempt\(\) \|\| ![a-zA-Z]+\) return;/g) || []).length, 2,
    '两个异步边界之后都必须丢弃过期尝试');

  console.log('✓ WebSocket：过期连接准备 reject 不再触发重连');
  console.log('✓ WebSocket：当前失败正常传播，过期成功与当前成功均正确处理');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
