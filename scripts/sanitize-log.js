'use strict';

const SENSITIVE_KEYS = /(["']?(?:deepseekApiKey|sessdata|biliJct|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|cookie|panel_token|csrf_token|password|token|SESSDATA|bili_jct|buvid3|buvid4)["']?\s*:\s*)("[^"]*"|'[^']*'|[^,\s}]+)/gi;
const SENSITIVE_QUERY = /([?&](?:deepseekApiKey|sessdata|biliJct|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|authorization|cookie|panel_token|csrf_token|password|token|SESSDATA|bili_jct|buvid3|buvid4)=)[^&#\s]+/gi;

function sanitizeSensitiveText(value, knownSecrets = []) {
  let text = String(value == null ? '' : value);
  for (const secret of knownSecrets) {
    if (typeof secret === 'string' && secret.length >= 4) text = text.split(secret).join('[REDACTED]');
  }
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]');
  text = text.replace(/(Authorization\s*:\s*)(?:Bearer\s+)?[^\s,;]+/gi, '$1[REDACTED]');
  text = text.replace(/\b(SESSDATA|bili_jct|buvid3|buvid4|panel_token)\s*=\s*[^;\s,]+/gi, '$1=[REDACTED]');
  text = text.replace(SENSITIVE_KEYS, '$1"[REDACTED]"');
  text = text.replace(SENSITIVE_QUERY, '$1[REDACTED]');
  return text;
}

module.exports = { sanitizeSensitiveText };
