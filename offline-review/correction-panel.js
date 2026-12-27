'use strict';

// 只接收分段汇总。每种原因共用一个循环定位按钮，段号始终按时间先后排列。
function renderCorrectionPanel(session, locate, { get, node }) {
  const { minutes, stats, rawPeak } = session;
  const actions = get('correction-actions');
  const summary = get('correction-summary');
  const back = get('correction-return');
  const reasons = [
    { key: 'duplicates', name: '重复', indices: [], total: 0 },
    { key: 'conflicts', name: '冲突', indices: [], total: 0 }
  ];
  actions.replaceChildren();
  actions.hidden = true;
  back.hidden = true;

  // 旧版没有原因分项。缺项或分项不守恒时，保留原有排除总数，不推测原因。
  const complete = minutes.every((b, index) => {
    for (const reason of reasons) {
      const n = b[reason.key];
      if (!Number.isSafeInteger(n) || n < 0) return false;
      if (n) reason.indices.push(index);
      reason.total += n;
    }
    return b.raw === b.count + b.duplicates + b.conflicts;
  });
  if (!complete || reasons.some(r => r.total !== stats[r.key])) {
    summary.textContent = '分段原因缺失或与总数不符，请核对离线文件版本。仍可查看排除总数。';
    return null;
  }
  if (!stats.duplicates && !stats.conflicts) {
    summary.textContent = '本场没有因重复或冲突排除的行。';
    return null;
  }

  function detail(b) {
    return '重复 ' + b.duplicates + ' 行，冲突 ' + b.conflicts + ' 行';
  }

  let intro = '校正前峰值待核对。';
  const peak = rawPeak && minutes[rawPeak.index];
  if (peak) {
    const tied = rawPeak.ties > 1 ? '（' + rawPeak.ties + ' 段并列，取最早）' : '';
    intro = '校正前峰值第 ' + (rawPeak.index + 1) + ' 段' + tied + '，' + peak.raw
      + ' 行校正为 ' + peak.count + ' 次，' + detail(peak) + '。';
  }
  summary.textContent = intro + '按原因依次查看，末段后回到首处。';

  for (const { name, indices, total } of reasons) {
    if (!total) continue;
    const button = node('button');
    button.type = 'button';
    button.setAttribute('aria-controls', 'minute-details');
    let cursor = 0;
    function label() {
      button.textContent = name + ' ' + total + ' 行 · 涉及 ' + indices.length + ' 段 · 查看第 '
        + (indices[cursor] + 1) + ' 段';
    }
    label();
    button.addEventListener('click', () => {
      const index = indices[cursor];
      locate(index, '整段' + detail(minutes[index]));
      cursor = (cursor + 1) % indices.length;
      label();
    });
    actions.append(button);
  }
  actions.hidden = false;
  back.hidden = false;
  return (heading, b) => {
    if (!b.duplicates && !b.conflicts) return;
    heading.tabIndex = -1;
    heading.append(node('small', '整段' + detail(b)));
  };
}
