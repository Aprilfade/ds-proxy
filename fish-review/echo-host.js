'use strict';

const { createEcho } = require('./integration/echo');

function createEchoHost({ onMiss, now } = {}) {
  // createEcho 在移除过期项后逐条通知，事件已是冻结的安全摘要。
  return createEcho({ now, onExpired: onMiss });
}

module.exports = { createEchoHost };
