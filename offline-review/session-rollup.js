'use strict';

const inspectSessionRollup = typeof module !== 'undefined' && module.exports
  ? module['require']('./session-rollup-contract.js').inspectSessionRollup
  : (typeof globalThis !== 'undefined' ? globalThis.inspectSessionRollup : null);

// 只消费已经校正的匿名场次汇总，不读取事件、账号、原文或场次编号。
const ROLLUP_TIMEZONE = 'UTC+08:00';
const ROLLUP_LIMITS = Object.freeze({ sessions: 32 });
const TOTAL_FIELDS = Object.freeze(['count', 'raw', 'duplicates', 'conflicts']);

function nonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validPeak(peak, count) {
  if (peak === null || peak === undefined) return peak === null;
  return !!peak && typeof peak === 'object' && !Array.isArray(peak)
    && Number.isSafeInteger(peak.index) && peak.index >= 0
    && Number.isSafeInteger(peak.count) && peak.count > 0 && peak.count <= count
    && Number.isSafeInteger(peak.ties) && peak.ties > 0;
}

function validPeakForDuration(peak, count, durationMs) {
  return validPeak(peak, count)
    && (peak === null || peak.index < Math.ceil(durationMs / 60000));
}

function summarizeSessionRollup(sessions, totals) {
  if (typeof inspectSessionRollup !== 'function') {
    return { ok: false, reason: '缺少按场次汇总契约，暂停显示汇总' };
  }
  const contract = inspectSessionRollup(sessions, totals);
  if (!contract.ok) return contract;
  if (!Array.isArray(sessions) || !totals || typeof totals !== 'object' || Array.isArray(totals)) {
    return { ok: false, reason: '场次或合计数据缺失，暂不显示场次汇总。' };
  }
  if (sessions.length > ROLLUP_LIMITS.sessions) {
    return { ok: false, reason: '场次数量超过离线上限，暂不显示场次汇总。' };
  }
  if (!TOTAL_FIELDS.every(field => nonNegativeInteger(totals[field]))) {
    return { ok: false, reason: '场次汇总字段不是可核验的非负整数，暂不显示场次汇总。' };
  }

  let durationMs = 0;
  let count = 0;
  let raw = 0;
  let duplicates = 0;
  let conflicts = 0;
  const rows = [];
  for (let index = 0; index < sessions.length; index++) {
    const session = sessions[index];
    const stats = session?.stats;
    if (!session || typeof session !== 'object' || !stats || typeof stats !== 'object'
      || !nonNegativeInteger(session.startMs) || !nonNegativeInteger(session.endMs)
      || session.endMs <= session.startMs || !nonNegativeInteger(stats.durationMs)
      || stats.durationMs !== session.endMs - session.startMs
      || !nonNegativeInteger(stats.raw) || !nonNegativeInteger(stats.count)
      || !nonNegativeInteger(stats.duplicates) || !nonNegativeInteger(stats.conflicts)
      || stats.count > stats.raw || stats.raw - stats.count !== stats.duplicates + stats.conflicts
      || !Number.isSafeInteger(stats.count * 60000)
      || !validPeakForDuration(session.peak, stats.count, stats.durationMs)) {
      return { ok: false, reason: '场次时长、计数或峰值无法核验，暂不显示场次汇总。' };
    }
    durationMs += stats.durationMs;
    count += stats.count;
    raw += stats.raw;
    duplicates += stats.duplicates;
    conflicts += stats.conflicts;
    if (![durationMs, count, raw, duplicates, conflicts].every(Number.isSafeInteger)) {
      return { ok: false, reason: '场次汇总超出安全整数范围，暂不显示场次汇总。' };
    }
    const excluded = stats.raw - stats.count;
    rows.push({
      ordinal: index + 1,
      durationMs: stats.durationMs,
      raw: stats.raw,
      count: stats.count,
      duplicates: stats.duplicates,
      conflicts: stats.conflicts,
      excluded,
      rate: stats.durationMs ? stats.count * 60000 / stats.durationMs : null,
      correctionShare: stats.raw ? excluded / stats.raw : null,
      peak: session.peak === null ? null : {
        segment: session.peak.index + 1,
        count: session.peak.count,
        ties: session.peak.ties
      }
    });
  }
  if (count !== totals.count || raw !== totals.raw || duplicates !== totals.duplicates
    || conflicts !== totals.conflicts) {
    return { ok: false, reason: '场次合计与全场分母不一致，暂不显示场次汇总。' };
  }
  return {
    ok: true,
    timezone: ROLLUP_TIMEZONE,
    denominator: totals.count,
    inputRows: totals.raw,
    durationMs,
    excluded: duplicates + conflicts,
    uncertainty: '未量化漏采、时间戳偏差和换号影响，不提供抽样误差或因果推断。',
    privacy: '只显示匿名场次汇总，不展示身份、原文、处罚信息或用户画像。',
    rows
  };
}

function formatDuration(durationMs) {
  const minutes = Math.floor(durationMs / 60000);
  const seconds = (durationMs % 60000) / 1000;
  return minutes + ' 分钟' + (seconds ? ' ' + seconds + ' 秒' : '');
}

function renderSessionRollup(sessions, totals) {
  const panel = document.getElementById('session-rollup-panel');
  const status = document.getElementById('session-rollup-status');
  const body = document.getElementById('session-rollup-rows');
  if (!panel || !status || !body) return;
  const result = summarizeSessionRollup(sessions, totals);
  panel.hidden = false;
  body.replaceChildren();
  if (!result.ok) {
    status.textContent = result.reason;
    return;
  }
  status.textContent = '按场次汇总 ' + result.rows.length + ' 场。校正后互动 ' + result.denominator
    + ' 次为全场分母，重复与冲突排除 ' + result.excluded + ' 行，观察 ' + formatDuration(result.durationMs)
    + '，时间显示口径为 ' + result.timezone + '。';
  for (const row of result.rows) {
    const tr = document.createElement('tr');
    const values = [
      '场次 ' + String(row.ordinal).padStart(2, '0'),
      formatDuration(row.durationMs),
      row.count + ' 次（分母）',
      row.rate === null ? '—' : row.rate.toFixed(2) + ' 次',
      row.raw + ' 行',
      row.excluded + ' 行（重复 ' + row.duplicates + '，冲突 ' + row.conflicts
        + (row.correctionShare === null ? '，无排除率分母' : '，排除率 ' + (row.correctionShare * 100).toFixed(1) + '%') + '）',
      row.peak ? '第 ' + row.peak.segment + ' 段 · ' + row.peak.count + ' 次'
        + (row.peak.ties > 1 ? '（并列 ' + row.peak.ties + '）' : '') : '无计入峰值'
    ];
    values.forEach((value, column) => {
      const cell = document.createElement(column === 0 ? 'th' : 'td');
      if (column === 0) cell.setAttribute('scope', 'row');
      cell.textContent = value;
      tr.append(cell);
    });
    body.append(tr);
  }
}

if (typeof module !== 'undefined') module.exports = { summarizeSessionRollup };
