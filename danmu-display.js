'use strict';

function asObject(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') return {};
  try { return JSON.parse(value) || {}; } catch {
    try { return JSON.parse(value.replace(/\\"/g, '"')) || {}; } catch { return {}; }
  }
}

// 只允许直播消息中的静态图片域名。服务端不代理图片，不转发凭据。
function imageUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 1024) return '';
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port ||
        !/^i[0-9]+\.hdslb\.com$/.test(url.hostname)) return '';
    return 'https://' + url.hostname + url.pathname;
  } catch { return ''; }
}

function readDanmuDisplay(info) {
  const meta = info[0] || [];
  const extra = asObject(meta[15]?.extra);
  const sticker = asObject(meta[13]);
  const image = imageUrl(sticker.url);
  const raw = String(info[1] ?? '').trim();
  const label = String(sticker.emoticon_unique || extra.emoticon_unique || '').slice(0, 80);
  const text = raw || String(extra.content || '').trim() || (image || label ? '[表情]' : '');
  const emotes = [];
  if (image) {
    emotes.push({ token: text, url: image, large: true });
  } else {
    const map = asObject(extra.emots);
    for (const token of new Set(text.match(/\[[^\[\]]{1,80}\]/g) || [])) {
      const url = imageUrl(map[token]?.url);
      if (url) emotes.push({ token, url });
      if (emotes.length === 24) break;
    }
  }
  return { text, emotes, extra };
}

module.exports = { readDanmuDisplay };
