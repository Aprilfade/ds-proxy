'use strict';

// 桌面端独占的匿名管道。关闭桌面端时走服务已有的排空与落盘流程。
require('../proxy-fix');
const { bindExit } = require('../fish-review/exit-host');
bindExit(process.stdin, signal => process.emit(signal), () => { process.exitCode = 1; });
