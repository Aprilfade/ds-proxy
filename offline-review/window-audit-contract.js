'use strict';

// 只核对连续峰窗口的匿名排除分项，不读取事件、身份或场次编号。
const WINDOW_MS = 60000;
const { inspectWindow } = require('./window-contract.js');

function nonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validTime(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= Date.UTC(2100, 0, 1);
}

function fail(reason) {
  return { ok: false, reason };
}

/**
 * 核对窗口内校正前行、重复行和冲突行的分项。
 * windowAudit 只允许描述 windowPeak 与固定分钟的实际交集，
 * 不把窗口外的排除行挪入窗口分母。
 */
function inspectWindowAudit(session) {
  if (!session || typeof session !== 'object') return fail('场次汇总缺失');
  if (session.windowPeak === null) {
    return session.windowAudit === null
      ? { ok: true, covered: [] }
      : fail('无连续窗口时不应存在窗口分项');
  }
  const peak = session.windowPeak;
  const audit = session.windowAudit;
  if (!Array.isArray(session.minutes) || !Array.isArray(audit)) {
    return fail('连续窗口分项缺失');
  }
  const window = inspectWindow(peak, session);
  if (!window.ok || !validTime(session.startMs) || !validTime(session.endMs)
    || session.endMs <= session.startMs || !validTime(peak.startMs)
    || peak.endMs !== peak.startMs + WINDOW_MS
    || peak.startMs < session.startMs || peak.endMs > session.endMs) {
    return fail('连续窗口无法核对');
  }
  const first = Math.floor((peak.startMs - session.startMs) / WINDOW_MS);
  const last = Math.floor((peak.endMs - 1 - session.startMs) / WINDOW_MS);
  if (first < 0 || last >= session.minutes.length || audit.length !== last - first + 1) {
    return fail('窗口分项覆盖范围不一致');
  }

  let raw = 0;
  let duplicates = 0;
  let conflicts = 0;
  let contributions = 0;
  for (let offset = 0; offset < audit.length; offset++) {
    const index = first + offset;
    const part = audit[offset];
    const bucket = session.minutes[index];
    const start = session.startMs + index * WINDOW_MS;
    const end = Math.min(session.endMs, start + WINDOW_MS);
    if (!bucket || bucket.startMs !== start || bucket.endMs !== end
      || !nonNegativeInteger(bucket.raw) || !nonNegativeInteger(bucket.count)
      || !nonNegativeInteger(bucket.duplicates) || !nonNegativeInteger(bucket.conflicts)
      || bucket.raw !== bucket.count + bucket.duplicates + bucket.conflicts
      || !part || typeof part !== 'object' || Array.isArray(part)
      || part.index !== index || !nonNegativeInteger(part.raw)
      || !nonNegativeInteger(part.duplicates) || !nonNegativeInteger(part.conflicts)
      || part.raw > bucket.raw || part.duplicates > bucket.duplicates
      || part.conflicts > bucket.conflicts) {
      return fail('窗口分项字段或分钟守恒无效');
    }
    const count = part.raw - part.duplicates - part.conflicts;
    if (count < 0 || count > bucket.count) return fail('窗口计入次数超过分钟分母');
    if (bucket.startMs >= peak.startMs && bucket.endMs <= peak.endMs
      && part.raw !== bucket.raw) {
      return fail('完整覆盖分钟的窗口行数不一致');
    }
    if (count) {
      const contribution = peak.parts[contributions++];
      if (!contribution || contribution.index !== index || contribution.count !== count) {
        return fail('窗口分项与连续峰贡献不一致');
      }
    }
    raw += part.raw;
    duplicates += part.duplicates;
    conflicts += part.conflicts;
    if (![raw, duplicates, conflicts].every(Number.isSafeInteger)) {
      return fail('窗口分项合计溢出');
    }
  }
  if (contributions !== peak.parts.length || raw - duplicates - conflicts !== peak.count) {
    return fail('窗口分项合计与连续峰不一致');
  }
  return { ok: true, covered: audit.map(part => part.index) };
}

if (typeof module !== 'undefined') module.exports = { inspectWindowAudit, WINDOW_MS };
