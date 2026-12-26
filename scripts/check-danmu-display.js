'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { readDanmuDisplay } = require('../danmu-display');
const source = fs.readFileSync(require.resolve('../proxy-fix'), 'utf8');
const items = [], checked = [];
const context = {
  readDanmuDisplay, wsState: {}, BOT_UID: '', selfUid: '',
  pushFeed: item => items.push(item),
  isViolation: text => { checked.push(text); return false; },
  pushLog: (_, message) => assert.fail(message)
};
const onDanmu = vm.runInNewContext(source.slice(source.indexOf('function onDanmu(json)'), source.indexOf('function isDuplicateSocketDropEvent')) + '\nonDanmu', context);
const url = 'https://i0.hdslb.com/bfs/test.png';
function emit(text, extra, sticker) {
  const meta = [];
  meta[13] = sticker;
  meta[15] = { extra };
  onDanmu({ info: [meta, text, [123, '模拟房管', 1]] });
  return items.at(-1);
}
const extra = JSON.stringify({ reply_uname: '模拟用户', emots: { '[赞]': { url: url + '?ignored=1' } } });
assert.equal(emit('[赞]', extra).emotes[0].url, url);
const mixed = emit('好[赞]呀[赞]', extra);
assert.equal(mixed.text, '好[赞]呀[赞]');
assert.equal(mixed.replyTo, '模拟用户');
assert.equal(mixed.emotes.length, 1);
assert.deepEqual(checked, ['好呀']);
assert.equal(emit('', {}, { url: url.slice(6) }).emotes[0].large, true);
assert.equal(emit('[未知表情]', '{').text, '[未知表情]');
assert.equal(emit('', { content: '[备用]' }).text, '[备用]');
assert.equal(emit('🙂', {}).text, '🙂');
for (const bad of ['javascript:bad', 'https://i0.hdslb.com.example.org/a', 'http://localhost/a', 'https://u@i0.hdslb.com/a']) {
  assert.equal(emit('[图]', {}, { url: bad }).emotes, undefined);
}
const count = items.length;
emit('', {});
assert.equal(items.length, count);
console.log('✓ 弹幕展示：纯表情、混排、大表情、未知标记、备用字段、来源限制及场控文本隔离');
