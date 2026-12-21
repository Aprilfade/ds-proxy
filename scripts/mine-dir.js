'use strict';

const path = require('node:path');

function resolveMineDir(configuredDir, requestedDir) {
  const configured = String(configuredDir || '').trim();
  if (!configured) throw new TypeError('configured mining directory is required');
  const root = path.resolve(configured);
  if (requestedDir !== undefined && requestedDir !== null && String(requestedDir).trim() !== '') {
    const requested = path.resolve(String(requestedDir));
    if (requested !== root) throw new RangeError('requested directory must match configured mining directory');
  }
  return root;
}

module.exports = { resolveMineDir };
