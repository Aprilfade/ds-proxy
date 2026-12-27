'use strict';

// 只审计统计器已经生成的匿名汇总，不读取事件、身份、原文或场次编号。
const AUDIT_MINUTE = 60000;
const AUDIT_LIMIT = Date.UTC(2100, 0, 1);
const AUDIT_MAX_SESSIONS = 32;
const AUDIT_KINDS = Object.freeze(['chat', 'gift', 'sc']);
const AUDIT_TIMEZONE = 'UTC+08:00';
const { inspectWindow } = require('./window-contract.js');
const { inspectWindowAudit } = require('./window-audit-contract.js');
const { inspectSessionOrder } = require('./session-order-contract.js');

function nonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validTime(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= AUDIT_LIMIT;
}

function issue(reason, details = []) {
  return { ok: false, reason, issues: details.slice(0, 8) };
}

function addIssue(issues, text) {
  if (issues.length < 8) issues.push(text);
}

function expectedPeak(minutes, key) {
  let best = null;
  for (let index = 0; index < minutes.length; index++) {
    const value = minutes[index][key];
    if (!value) continue;
    if (!best || value > best.count) best = { index, count: value, ties: 1 };
    else if (value === best.count) best.ties++;
  }
  return best;
}

function samePeak(actual, expected) {
  if (actual === null || expected === null) return actual === expected;
  return !!actual && actual.index === expected.index && actual.count === expected.count
    && actual.ties === expected.ties;
}

function localDay(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
}

function auditReviewResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)
    || !Array.isArray(result.sessions) || !result.totals || typeof result.totals !== 'object'
    || Array.isArray(result.totals)) {
    return issue('统计结果结构缺失，无法进行一致性审计。');
  }
  const { sessions, totals } = result;
  if (sessions.length > AUDIT_MAX_SESSIONS) {
    return issue('场次数量超过离线上限，无法进行一致性审计。');
  }
  const orderAudit = inspectSessionOrder(sessions);
  if (!orderAudit.ok) {
    return issue('\u573a\u6b21\u7ed3\u679c\u987a\u5e8f\u65e0\u6cd5\u901a\u8fc7\u4e00\u81f4\u6027\u5ba1\u8ba1', [orderAudit.reason]);
  }
  const totalFields = ['rows', 'invalid', 'outside', 'raw', 'duplicates', 'conflicts',
    'conflictGroups', 'count', 'durationMs', 'unassigned'];
  const issues = [];
  for (const field of totalFields) {
    if (!nonNegativeInteger(totals[field])) addIssue(issues, '合计字段 ' + field + ' 不是非负整数');
  }
  if (!totals.kinds || typeof totals.kinds !== 'object' || Array.isArray(totals.kinds)) {
    addIssue(issues, '合计分类字段缺失');
  } else {
    for (const kind of AUDIT_KINDS) {
      if (!nonNegativeInteger(totals.kinds[kind])) addIssue(issues, '合计分类字段缺失');
    }
  }
  if (issues.length) return issue('合计字段无法核验，暂停一致性审计。', issues);

  let durationMs = 0;
  let raw = 0;
  let count = 0;
  let duplicates = 0;
  let conflicts = 0;
  let conflictGroups = 0;
  let invalid = 0;
  let outside = 0;
  const kinds = { chat: 0, gift: 0, sc: 0 };
  let sessionsCrossingDay = 0;
  const rows = [];

  for (let ordinal = 0; ordinal < sessions.length; ordinal++) {
    const session = sessions[ordinal];
    const stats = session?.stats;
    if (!session || typeof session !== 'object' || !stats || typeof stats !== 'object'
      || !validTime(session.startMs) || !validTime(session.endMs)
      || session.endMs <= session.startMs || session.endMs > AUDIT_LIMIT
      || !Array.isArray(session.minutes)) {
      addIssue(issues, '场次时长或分钟数组缺失');
      continue;
    }
    const span = session.endMs - session.startMs;
    const expectedLength = Math.ceil(span / AUDIT_MINUTE);
    if (!Number.isSafeInteger(span) || session.minutes.length !== expectedLength) {
      addIssue(issues, '分钟数量与观察时长不一致');
      continue;
    }
    const statFields = ['rows', 'invalid', 'outside', 'raw', 'duplicates', 'conflicts',
      'conflictGroups', 'count', 'durationMs'];
    if (!statFields.every(field => nonNegativeInteger(stats[field]))
      || stats.durationMs !== span || stats.raw !== stats.count + stats.duplicates + stats.conflicts
      || stats.rows !== stats.invalid + stats.outside + stats.raw
      || !stats.kinds || typeof stats.kinds !== 'object'
      || !AUDIT_KINDS.every(kind => nonNegativeInteger(stats.kinds[kind]))
      || AUDIT_KINDS.reduce((sum, kind) => sum + stats.kinds[kind], 0) !== stats.count
      || stats.perMinute !== stats.count * AUDIT_MINUTE / span) {
      addIssue(issues, '场次统计分项不守恒');
      continue;
    }

    let minuteRaw = 0;
    let minuteCount = 0;
    let minuteDuplicates = 0;
    let minuteConflicts = 0;
    let minuteDuration = 0;
    let minuteShapeOk = true;
    for (let index = 0; index < session.minutes.length; index++) {
      const bucket = session.minutes[index];
      const start = session.startMs + index * AUDIT_MINUTE;
      const end = Math.min(session.endMs, start + AUDIT_MINUTE);
      if (!bucket || bucket.startMs !== start || bucket.endMs !== end
        || !nonNegativeInteger(bucket.raw) || !nonNegativeInteger(bucket.count)
        || !nonNegativeInteger(bucket.duplicates) || !nonNegativeInteger(bucket.conflicts)
        || bucket.raw !== bucket.count + bucket.duplicates + bucket.conflicts) {
        minuteShapeOk = false;
        break;
      }
      minuteRaw += bucket.raw;
      minuteCount += bucket.count;
      minuteDuplicates += bucket.duplicates;
      minuteConflicts += bucket.conflicts;
      minuteDuration += bucket.endMs - bucket.startMs;
    }
    const rawPeak = expectedPeak(session.minutes, 'raw');
    const peak = expectedPeak(session.minutes, 'count');
    if (!minuteShapeOk || minuteDuration !== span || minuteRaw !== stats.raw
      || minuteCount !== stats.count || minuteDuplicates !== stats.duplicates
      || minuteConflicts !== stats.conflicts || !samePeak(session.rawPeak, rawPeak)
      || !samePeak(session.peak, peak) || !inspectWindow(session.windowPeak, session).ok
      || !inspectWindowAudit(session).ok) {
      addIssue(issues, '分钟分项、峰值或连续窗口无法与场次汇总对齐');
      continue;
    }

    durationMs += span;
    raw += stats.raw;
    count += stats.count;
    duplicates += stats.duplicates;
    conflicts += stats.conflicts;
    conflictGroups += stats.conflictGroups;
    invalid += stats.invalid;
    outside += stats.outside;
    for (const kind of AUDIT_KINDS) kinds[kind] += stats.kinds[kind];
    const crossesDay = localDay(session.startMs) !== localDay(session.endMs - 1);
    if (crossesDay) sessionsCrossingDay++;
    rows.push({
      ordinal: ordinal + 1,
      minutes: expectedLength,
      durationMs: span,
      raw: stats.raw,
      count: stats.count,
      duplicates: stats.duplicates,
      conflicts: stats.conflicts,
      peak: peak ? { segment: peak.index + 1, count: peak.count, ties: peak.ties } : null,
      crossesDay
    });
  }

  const expectedTotals = {
    durationMs, raw, count, duplicates, conflicts, conflictGroups, invalid, outside,
    rows: raw + invalid + outside + totals.unassigned
  };
  for (const field of Object.keys(expectedTotals)) {
    if (totals[field] !== expectedTotals[field]) addIssue(issues, '合计字段 ' + field + ' 与场次不一致');
  }
  if (totals.count !== totals.kinds.chat + totals.kinds.gift + totals.kinds.sc) {
    addIssue(issues, '合计分类与互动分母不一致');
  }
  for (const kind of AUDIT_KINDS) {
    if (totals.kinds[kind] !== kinds[kind]) addIssue(issues, '合计分类与场次不一致');
  }
  const expectedRate = durationMs ? count * AUDIT_MINUTE / durationMs : null;
  if (totals.perMinute !== expectedRate) addIssue(issues, '合计平均每分钟与分母不一致');
  if (issues.length) return issue('统计结果未通过一致性审计。', issues);

  return {
    ok: true,
    sessionCount: sessions.length,
    denominator: totals.count,
    inputRows: totals.raw,
    excluded: totals.duplicates + totals.conflicts,
    durationMs,
    sessionsCrossingDay,
    timezone: AUDIT_TIMEZONE,
    uncertainty: '未量化漏采、时间戳偏差和换号影响，不提供抽样误差或因果推断。',
    privacy: '只返回匿名汇总和段序号，不返回身份、原文、事件编号或处罚信息。',
    rows
  };
}

if (typeof module !== 'undefined') module.exports = { auditReviewResult };
