'use strict';

// 只消费校正后的匿名分类合计，不接触事件、身份或原文。
const COMPOSITION_KINDS = Object.freeze([
  Object.freeze({ key: 'chat', label: '弹幕' }),
  Object.freeze({ key: 'gift', label: '礼物' }),
  Object.freeze({ key: 'sc', label: '醒目留言' })
]);

function summarizeComposition(totals) {
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const counts = COMPOSITION_KINDS.map(({ key }) => totals?.kinds?.[key]);
  if (!valid(totals?.count) || !counts.every(valid)) {
    return { ok: false, reason: '分类数据缺失或不是非负整数' };
  }
  const sum = counts.reduce((total, count) => total + count, 0);
  if (!valid(sum) || sum !== totals.count) {
    return { ok: false, reason: '分类合计与校正后互动次数不一致' };
  }
  return {
    ok: true,
    denominator: totals.count,
    rows: COMPOSITION_KINDS.map(({ key, label }, index) => ({
      key, label, count: counts[index], share: totals.count ? counts[index] / totals.count : null
    }))
  };
}

function renderComposition(totals) {
  const panel = document.getElementById('composition-panel');
  const status = document.getElementById('composition-status');
  const body = document.getElementById('composition-rows');
  if (!panel || !status || !body) return;
  const result = summarizeComposition(totals);
  body.replaceChildren();
  if (!result.ok) {
    panel.hidden = false;
    status.textContent = result.reason + '，暂不展示分类占比。';
    return;
  }
  panel.hidden = false;
  status.textContent = result.denominator
    ? '分母为合计校正后互动 ' + result.denominator + ' 次。各类次数相加应等于该分母，占比独立四舍五入到 0.1%。'
    : '合计校正后互动为 0 次，比例没有可用分母。';
  for (const row of result.rows) {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.setAttribute('scope', 'row');
    th.textContent = row.label;
    const count = document.createElement('td');
    count.textContent = row.count + ' 次';
    const share = document.createElement('td');
    share.textContent = row.share === null ? '—' : (row.share * 100).toFixed(1) + '%';
    tr.append(th, count, share);
    body.append(tr);
  }
}

if (typeof module !== 'undefined') module.exports = { summarizeComposition };
