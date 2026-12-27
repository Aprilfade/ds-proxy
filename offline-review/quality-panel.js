'use strict';

// 只读取统计器已经校正的合计，不接触事件、身份或原文。
const QUALITY_TIMEZONE = 'UTC+08:00';
const QUALITY_EXCLUDED = Object.freeze([
  ['duplicates', '重复排除'],
  ['conflicts', '冲突排除'],
  ['outside', '场外排除'],
  ['invalid', '格式无效'],
  ['unassigned', '无归属']
]);

function nonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function summarizeQuality(sessions, totals) {
  if (!Array.isArray(sessions) || !totals || typeof totals !== 'object') {
    return { ok: false, reason: '统计输入缺失，暂不显示数据质量卡片。' };
  }
  const totalFields = ['rows', 'count', 'duplicates', 'conflicts', 'outside', 'invalid', 'unassigned'];
  if (!totalFields.every(field => nonNegativeInteger(totals[field]))) {
    return { ok: false, reason: '合计字段不是可核验的非负整数，暂不显示数据质量卡片。' };
  }
  let durationMs = 0;
  let sessionInteractions = 0;
  let sessionsWithInteraction = 0;
  let shortSessions = 0;
  for (const session of sessions) {
    if (!session || !nonNegativeInteger(session.startMs) || !nonNegativeInteger(session.endMs)
      || session.endMs <= session.startMs || !session.stats
      || !nonNegativeInteger(session.stats.count)) {
      return { ok: false, reason: '场次时长或计入次数无法核验，暂不显示数据质量卡片。' };
    }
    durationMs += session.endMs - session.startMs;
    if (!Number.isSafeInteger(durationMs)) {
      return { ok: false, reason: '观察时长超出安全整数范围，暂不显示数据质量卡片。' };
    }
    if (session.stats.count > 0) sessionsWithInteraction++;
    sessionInteractions += session.stats.count;
    if (session.endMs - session.startMs < 60000) shortSessions++;
  }
  if (sessionInteractions !== totals.count) {
    return { ok: false, reason: '场次计入次数与合计分母不一致，暂不显示数据质量卡片。' };
  }
  const excluded = QUALITY_EXCLUDED.reduce((sum, [key]) => sum + totals[key], 0);
  const expectedRows = totals.count + excluded;
  if (!Number.isSafeInteger(expectedRows) || expectedRows !== totals.rows) {
    return { ok: false, reason: '输入行与计入及排除项不守恒，暂不显示数据质量卡片。' };
  }
  return {
    ok: true,
    denominator: totals.count,
    inputRows: totals.rows,
    excluded,
    duplicates: totals.duplicates,
    conflicts: totals.conflicts,
    exclusionShare: totals.rows ? excluded / totals.rows : null,
    durationMs,
    sessionCount: sessions.length,
    sessionsWithInteraction,
    shortSessions,
    timezone: QUALITY_TIMEZONE,
    rounding: '占比显示到 0.1 个百分点，单类显示误差不超过 0.05 个百分点。',
    uncertainty: '不提供抽样误差或因果推断，漏采、时间戳偏差和换号影响未量化。',
    privacy: '只显示匿名合计，不显示 uid、原文、eventId、处罚信息或用户画像。'
  };
}

function renderQuality(sessions, totals) {
  const panel = document.getElementById('quality-panel');
  const status = document.getElementById('quality-status');
  const items = document.getElementById('quality-items');
  if (!panel || !status || !items) return;
  const result = summarizeQuality(sessions, totals);
  panel.hidden = false;
  items.replaceChildren();
  if (!result.ok) {
    status.textContent = result.reason;
    return;
  }
  status.textContent = result.inputRows === result.denominator
    ? '输入行全部计入，守恒核验通过。'
    : '守恒核验通过，排除行已从互动分母中剔除。';
  const exclusionShare = result.exclusionShare === null
    ? '暂无分母' : (result.exclusionShare * 100).toFixed(1) + '%';
  const minutes = Math.floor(result.durationMs / 60000);
  const seconds = (result.durationMs % 60000) / 1000;
  const duration = minutes + ' 分钟' + (seconds ? ' ' + seconds + ' 秒' : '');
  const rows = [
    ['互动分母', result.denominator + ' 次校正后互动'],
    ['输入与排除', result.inputRows + ' 行，排除 ' + result.excluded + ' 行（' + exclusionShare + '）'],
    ['重复与冲突', '重复 ' + result.duplicates + ' 行，冲突 ' + result.conflicts + ' 行'],
    ['观察范围', result.sessionCount + ' 场，合计 ' + duration + '（' + result.durationMs + ' 毫秒）'],
    ['短场提示', result.shortSessions ? result.shortSessions + ' 场不足 60 秒，均值按实长折算' : '没有不足 60 秒的场次'],
    ['时区', result.timezone],
    ['显示误差', result.rounding],
    ['统计不确定性', result.uncertainty],
    ['隐私边界', result.privacy]
  ];
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = value;
    row.append(term, detail);
    items.append(row);
  }
}

if (typeof module !== 'undefined') module.exports = { summarizeQuality };
