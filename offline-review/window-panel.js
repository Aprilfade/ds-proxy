'use strict';

// 组件只接收分场汇总。分段按钮显示该段落入连续窗口的次数。
function renderWindowPanel(session, formatTime, locate, audit, fixedVerified = true, issue = null) {
  const get = id => document.getElementById(id);
  const peak = session.windowPeak;
  const parts = get('window-parts');
  const note = get('window-audit');
  const conflicts = get('window-conflicts');
  if (conflicts) conflicts.hidden = true;
  if (note) {
    note.hidden = !peak;
    note.textContent = peak ? audit?.summary || '窗内校正明细暂不可用，请核对离线文件版本。' : '';
  }
  get('window-return').hidden = !peak;
  parts.hidden = !peak;

  if (!peak) {
    // 时长已能确定没有完整窗口，缺少原因组件时仍保留短场说明。
    const { startMs, endMs, stats } = session;
    const short = peak === null && session.windowAudit == null
      && Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs)
      && startMs >= 0 && endMs <= Date.UTC(2100, 0, 1) && endMs > startMs
      && stats.durationMs === endMs - startMs && stats.durationMs < 60000;
    let status;
    if (issue) status = { label: '待核对', reason: issue };
    else if (short) status = { label: '无完整窗口', reason: '观察不足 60 秒，不外推' };
    else if (typeof explainWindowAbsence === 'function') status = explainWindowAbsence(session);
    const { label, reason } = status || {
      label: peak === undefined ? '暂无窗口数据' : '待核对',
      reason: '请使用同一版本的离线文件'
    };
    if (conflicts && status?.allConflicts && get('correction-actions')?.hidden === false) {
      conflicts.hidden = false;
    }
    get('window-count').textContent = label;
    get('window-diff').textContent = '';
    get('window-period').textContent = reason;
    parts.replaceChildren();
    const announcement = label === '待核对' ? '峰值待核对' : label;
    return '连续 60 秒' + announcement + '。' + reason + '。';
  }

  const start = formatTime(peak.startMs);
  const end = formatTime(peak.endMs);
  const period = start + ' – ' + (start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end);
  get('window-count').textContent = peak.count + ' 次';
  if (fixedVerified && session.peak && session.peak.count <= peak.count) {
    const diff = peak.count - session.peak.count;
    get('window-diff').textContent = diff ? '比固定分段峰值多 ' + diff + ' 次' : '与固定分段峰值相同';
  } else {
    get('window-diff').textContent = '固定分段峰值待核对';
  }
  get('window-period').textContent = period + ' · UTC+08:00 · 不含终点';

  parts.replaceChildren(...(audit?.parts || peak.parts).map(({ index, count, raw, detail }) => {
    const button = document.createElement('button');
    button.type = 'button';
    const label = count ? '窗内 ' + count + ' 次' : '窗内仅排除 ' + raw + ' 行';
    button.textContent = '查看第 ' + (index + 1) + ' 段 · ' + label;
    button.setAttribute('aria-controls', 'minute-details');
    button.addEventListener('click', () => locate(index, detail));
    return button;
  }));
  return '连续 60 秒峰值 ' + peak.count + ' 次，' + period + '。' + (note?.textContent || '');
}
