'use strict';

const fs = require('node:fs');

const MAX_PROXY_LOG_BYTES = 5 * 1024 * 1024;

// 原位截断，避免 Windows 后台启动器仍持有旧 stdout 文件句柄时发生重命名问题。
function truncateLogIfNeeded(filePath, maxBytes = MAX_PROXY_LOG_BYTES) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }

  if (!stat.isFile() || stat.size <= maxBytes) return false;
  fs.truncateSync(filePath, 0);
  return true;
}

module.exports = { MAX_PROXY_LOG_BYTES, truncateLogIfNeeded };
