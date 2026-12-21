'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { resolveMineDir } = require('./mine-dir');

const root = path.resolve('test-recordings');
assert.equal(resolveMineDir(root), root);
assert.equal(resolveMineDir(root, root), root);
assert.equal(resolveMineDir(root, path.join(root, '.')), root);
assert.throws(() => resolveMineDir(root, path.resolve('..')), /must match configured/);
assert.throws(() => resolveMineDir(root, path.join(root, '..', 'secrets')), /must match configured/);
assert.throws(() => resolveMineDir('', undefined), /required/);
console.log('✓ recording scan is pinned to the configured root; traversal and alternate paths are rejected');
