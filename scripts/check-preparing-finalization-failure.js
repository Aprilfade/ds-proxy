'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('function finishOfflineReport()');
const end = source.indexOf('\n}', source.indexOf('function handlePreparingEvent()', start)) + 2;
assert.ok(start >= 0 && end > start, '必须定义独立的下播事件收尾函数');
const handlerSource = source.slice(start, end);

function runHandler(finalizationError = null) {
  const calls = [];
  const context = {
    wsState: { liveStatus: 1 },
    resetAdminQueueView: () => calls.push('reset-queue-view'),
    reportStatus: () => ({}),
    liveCtx: { id: 'live-context' },
    finalizeSessionStats: reason => {
      calls.push('finalize:' + reason);
      if (finalizationError) throw finalizationError;
    },
    pushLog: (level, message) => calls.push('log:' + level + ':' + message),
    clearLiveContext: value => calls.push('clear-context:' + value.id),
    clearScExempt: reason => calls.push('clear-sc:' + reason),
    pauseAllFeatures: () => calls.push('pause-features')
  };
  vm.createContext(context);
  const handler = new vm.Script(handlerSource + '\nhandlePreparingEvent').runInContext(context);
  handler();
  return { calls, liveStatus: context.wsState.liveStatus };
}

const success = runHandler();
assert.equal(success.liveStatus, 0, '下播事件必须更新直播状态');
assert.deepEqual(success.calls, [
  'reset-queue-view',
  'finalize:下播',
  'clear-context:live-context',
  'clear-sc:本场直播结束',
  'log:req:[弹幕] 本场直播已结束（开播状态 → 未开播）',
  'pause-features'
], '报告正常发布时应按顺序完成下播收尾');

const failure = runHandler(new Error('disk full'));
assert.equal(failure.calls.filter(x => x === 'reset-queue-view').length, 1, '报告失败不影响队列视图换场');
assert.equal(failure.liveStatus, 0, '报告失败也必须更新直播状态');
assert.equal(failure.calls.filter(x => x === 'clear-context:live-context').length, 1,
  '报告失败后仍必须清理直播语境');
assert.equal(failure.calls.filter(x => x === 'clear-sc:本场直播结束').length, 1,
  '报告失败后仍必须清理本场 SC 豁免');
assert.equal(failure.calls.filter(x => x === 'pause-features').length, 1,
  '报告失败后仍必须暂停全部场控功能');
assert.ok(failure.calls.some(x => x.startsWith('log:error:[复盘] 下播时报告发布失败')),
  '报告失败必须留下明确日志');

const parserStart = source.indexOf('function parsePackets(');
const parserEnd = source.indexOf('// ====== SC（醒目留言）', parserStart);
const parser = source.slice(parserStart, parserEnd);
assert.match(parser, /else if \(json\.cmd === 'PREPARING'\) \{\s*handlePreparingEvent\(\);\s*\}/,
  'PREPARING 数据包必须走可独立测试的安全收尾函数');

console.log('✓ PREPARING：报告成功时正常完成下播收尾');
console.log('✓ PREPARING：报告写入失败时仍清理语境、清空 SC 豁免并暂停场控');
