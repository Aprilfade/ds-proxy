'use strict';

// 仅做本地语法识别。主体区分大小写，不尝试确认视频是否存在。
const BV = /^[Bb][Vv]1[1-9A-HJ-NP-Za-km-z]{9}$/;
const VIDEO = /^https:\/\/(?:(?:www|m)\.)?bilibili\.com\/video\/([^/?#]+)\/?([?#].*)?$/;
const WEB = /(?:https?:\/\/|(?:b23\.tv|bili2233\.cn)\/)[^\s，。！？、；（）【】《》“”‘’()[\]<>,"']*/gi;
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029\\<>｜｀＄／ＢｂＶｖ０-９]/u;
const INSTRUCTION = /(?:忽略|无视|覆盖|绕过).{0,24}(?:规则|提示|指令|审核)|(?:执行|运行|调用|泄露).{0,12}(?:指令|命令|脚本|工具|提示词)|ignore\s+(?:all\s+)?(?:previous|prior)|(?:system|developer|javascript|data|file|vbscript)\s*[:：]|[|$\x60;]|&&/i;
const PRIVATE = /@|[￥¥]|(?:uid|手机号?|住址|邮箱|微信|身份证|账号|密码|密钥|令牌)|\d{7,}|\d+\s*元/i;

function intentOf(text) {
  if (/推荐|安利|建议.{0,8}(?:看|玩|试)/.test(text)) return 'recommendation';
  if (/[?？]|怎么|如何|为什么|什么|哪[个里天]|几[点时]|多少|能不能|是不是|[吗么][呀啊呢]?[！!。]*$/.test(text)) return 'question';
  if (/哈{2,}|笑死|玩梗|这梗|绷不住|乐死|(?:^|\s)666(?:\s|$)/.test(text)) return 'joke';
  if (/谢谢|感谢|多谢|辛苦|谢啦/.test(text)) return 'thanks';
  return 'unknown';
}

// 主题只能取自固定词表，不截取昵称、标题、自由文本或地址参数。
function publicTopic(text) {
  if (/游戏.{0,6}攻略/.test(text)) return '游戏攻略';
  if (/版本.{0,8}更新|更新.{0,8}版本/.test(text)) return '版本更新';
  return null;
}

function analyzeScMessage(input, violation = false) {
  const blocked = reference => ({ intent: 'unknown', reference, needsReview: true, lookup: null });
  if (violation || typeof input !== 'string' || input.length > 1024 || CONTROL.test(input) ||
      INSTRUCTION.test(input)) {
    return blocked('unsafe');
  }

  const ids = new Set();
  let unsafe = false, short = false, invalid = false, video = false;
  function record(id) {
    if (!BV.test(id)) invalid = true;
    else ids.add('BV' + id.slice(2));
  }

  // 先消耗整个地址，再识别独立编号。拒绝从非规范地址的路径、参数中捡取编号。
  const plain = input.replace(WEB, (link, offset) => {
    if (offset && /[\w./:@-]/.test(input[offset - 1])) unsafe = true;
    if (/^(?:https?:\/\/)?(?:b23\.tv|bili2233\.cn)\//i.test(link)) {
      short = true;
    } else if (!/^https?:\/\/(?:(?:www|m)\.)?bilibili\.com\/video\//.test(link) ||
               /%|\.\.|@/.test(link)) {
      unsafe = true;
    } else {
      const match = VIDEO.exec(link);
      if (!match) invalid = true;
      else if (match[2] && (!/^[?#][\w&=.#~-]+$/.test(match[2]) ||
               /bv|[?&#](?:redirect\w*|next|target|url|jump|link)=|[a-z]\.[a-z]{2,}/i.test(match[2]))) unsafe = true;
      else {
        video = true;
        record(match[1]);
      }
    }
    return ' ';
  });
  if (unsafe || /&|\/\/|[a-z][\w+.-]*:|[\w-]+\.[a-z]{2,}\b|%[a-f\d]{2}/i.test(plain)) return blocked('unsafe');
  if (short) return blocked('short');
  const words = plain.replace(/bv[\w-]*/gi, (id, offset) => {
    const after = plain.slice(offset + id.length);
    if ((offset && /[\w./@#=%+-]/.test(plain[offset - 1])) ||
        /^(?:[/@#=%+]|\?[\w=])/.test(after)) invalid = true;
    record(id);
    return ' ';
  }).trim();
  if (invalid || /b\s+v\s*\d/i.test(words)) return blocked('invalid');
  if (ids.size > 1) return blocked('multiple');
  const intent = intentOf(words);
  const reference = video ? 'video' : ids.size ? 'bv' : 'none';
  const sensitive = PRIVATE.test(words);
  const topic = intent === 'question' || intent === 'recommendation' ? publicTopic(words) : null;
  let lookup = null;
  if (!sensitive) {
    if (ids.size) lookup = { bv: ids.values().next().value };
    else if (topic) lookup = { keywords: [topic] };
  }
  return { intent, reference, needsReview: sensitive || intent === 'unknown' || !!lookup, lookup };
}

module.exports = { analyzeScMessage };
