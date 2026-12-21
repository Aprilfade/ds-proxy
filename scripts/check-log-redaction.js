'use strict';

const assert = require('node:assert/strict');
const { sanitizeSensitiveText } = require('./sanitize-log');

const secrets = ['fake-deepseek-secret-123', 'fake-proxy-secret-456', 'fake-sessdata-789', 'fake-bili-jct-abc', 'fake-panel-token-def'];
const input = [
  'Authorization: Bearer fake-deepseek-secret-123',
  'Authorization: Bearer fake-proxy-secret-456',
  'Cookie: SESSDATA=fake-sessdata-789; bili_jct=fake-bili-jct-abc; panel_token=fake-panel-token-def',
  '{"deepseekApiKey":"fake-deepseek-secret-123","password":"plain-password-value","token":"opaque-token-value"}',
  'https://example.test/socket?token=opaque-token-value&csrf_token=fake-bili-jct-abc'
].join(' | ');
const output = sanitizeSensitiveText(input, secrets);
for (const secret of secrets) assert.equal(output.includes(secret), false, 'known runtime secret must be redacted');
assert.match(output, /Authorization: \[REDACTED\]/);
assert.match(output, /Cookie: "\[REDACTED\]"/);
assert.match(output, /password.*REDACTED/);
assert.match(output, /token.*REDACTED/);
assert.equal(sanitizeSensitiveText('ordinary operational message', secrets), 'ordinary operational message');
console.log('✓ secret redaction covers known credentials, bearer headers, cookie fields, JSON keys and URL query parameters');
