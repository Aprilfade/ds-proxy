'use strict';

// 桌面端独占的匿名管道。关闭桌面端时走服务已有的排空与落盘流程。
require('../proxy-fix');
process.stdin.once('end', () => process.emit('SIGTERM'));
process.stdin.resume();
