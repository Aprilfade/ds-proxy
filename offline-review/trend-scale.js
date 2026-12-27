'use strict';

// 仅接收已核对的全场峰高。空场用 0 表示，不从当前页猜测整场上限。
function buildTrendScales(rawMax, countMax) {
  if (!Number.isSafeInteger(rawMax) || !Number.isSafeInteger(countMax)
    || countMax < 0 || rawMax < countMax) return null;

  // 双柱保留原有四格。单柱最多四格，去掉峰值以上多余的整格，小样本仍用整数刻度。
  const sharedStep = Math.max(1, Math.ceil(rawMax / 4));
  const sharedTop = sharedStep * 4;
  const step = Math.max(1, Math.ceil(countMax / 4));
  const top = step * Math.max(1, Math.ceil(countMax / step));
  if (!Number.isSafeInteger(sharedTop) || !Number.isSafeInteger(top)) return null;

  const hint = countMax && top < sharedTop ? '只看校正后可将上限调至 ' + top + ' 次。' : '';
  return {
    both: {
      step: sharedStep, top: sharedTop,
      label: '双柱共用本场纵轴 0–' + sharedTop + '，每格 ' + sharedStep + '。' + hint
    },
    net: {
      step, top,
      label: '只看校正后 · 本场纵轴 0–' + top + ' 次，每格 ' + step + ' 次。'
        + (countMax ? '' : '本场计入 0 次。') + '逐分钟表保留校正前后数据。'
    }
  };
}

if (typeof module !== 'undefined') module.exports = buildTrendScales;
