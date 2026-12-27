'use strict';

// 只核对匿名场次汇总、分钟桶和合计，不读取事件、身份、原文或处罚字段。
(function attach(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (root) root.inspectSessionRollup = api.inspectSessionRollup;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const MINUTE = 60000;
  const LIMIT = Date.UTC(2100, 0, 1);
  const MAX_SESSIONS = 32;
  const FIELDS = Object.freeze(['count', 'raw', 'duplicates', 'conflicts']);

  function nonNegativeInteger(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }

  function validTime(value) {
    return Number.isSafeInteger(value) && value >= 0 && value <= LIMIT;
  }

  function fail(reason) {
    return { ok: false, reason };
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
    return !!actual && !Array.isArray(actual)
      && actual.index === expected.index && actual.count === expected.count
      && actual.ties === expected.ties;
  }

  function inspectSessionRollup(sessions, totals) {
    if (!Array.isArray(sessions) || !totals || typeof totals !== 'object'
      || Array.isArray(totals)) return fail('场次或合计结构缺失，暂停按场次汇总');
    if (sessions.length > MAX_SESSIONS) return fail('场次数量超过离线上限，暂停按场次汇总');
    if (!FIELDS.every(field => nonNegativeInteger(totals[field]))) {
      return fail('场次合计分母字段不可核验，暂停按场次汇总');
    }

    let previousStart = null;
    let durationMs = 0;
    let count = 0;
    let raw = 0;
    let duplicates = 0;
    let conflicts = 0;
    for (const session of sessions) {
      const stats = session?.stats;
      if (!session || typeof session !== 'object' || Array.isArray(session)
        || !validTime(session.startMs) || !validTime(session.endMs)
        || session.endMs <= session.startMs || (previousStart !== null && session.startMs < previousStart)
        || !stats || typeof stats !== 'object' || Array.isArray(stats)
        || !nonNegativeInteger(stats.durationMs) || stats.durationMs !== session.endMs - session.startMs
        || !Array.isArray(session.minutes)) {
        return fail('场次时间或分钟桶结构无法核验，暂停按场次汇总');
      }
      previousStart = session.startMs;
      const expectedLength = Math.ceil(stats.durationMs / MINUTE);
      if (session.minutes.length !== expectedLength) {
        return fail('分钟桶数量与场次观察时长不一致，暂停按场次汇总');
      }

      const sums = { count: 0, raw: 0, duplicates: 0, conflicts: 0 };
      for (let index = 0; index < session.minutes.length; index++) {
        const bucket = session.minutes[index];
        const start = session.startMs + index * MINUTE;
        const end = Math.min(session.endMs, start + MINUTE);
        if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)
          || bucket.startMs !== start || bucket.endMs !== end
          || !FIELDS.every(field => nonNegativeInteger(bucket[field]))
          || bucket.raw !== bucket.count + bucket.duplicates + bucket.conflicts) {
          return fail('分钟桶边界或去重分项不守恒，暂停按场次汇总');
        }
        for (const field of FIELDS) sums[field] += bucket[field];
      }
      if (!FIELDS.every(field => nonNegativeInteger(stats[field]) && stats[field] === sums[field])) {
        return fail('场次分母与分钟桶合计不一致，暂停按场次汇总');
      }
      if (stats.raw !== stats.count + stats.duplicates + stats.conflicts) {
        return fail('校正前行数与去重冲突分项不守恒，暂停按场次汇总');
      }
      if (!samePeak(session.peak, expectedPeak(session.minutes, 'count'))) {
        return fail('校正后峰值与分钟分母不一致，暂停按场次汇总');
      }

      durationMs += stats.durationMs;
      count += stats.count;
      raw += stats.raw;
      duplicates += stats.duplicates;
      conflicts += stats.conflicts;
      if (![durationMs, count, raw, duplicates, conflicts].every(Number.isSafeInteger)) {
        return fail('场次合计超出安全整数范围，暂停按场次汇总');
      }
    }
    if (count !== totals.count || raw !== totals.raw || duplicates !== totals.duplicates
      || conflicts !== totals.conflicts) {
      return fail('场次合计与全场分母不一致，暂停按场次汇总');
    }
    return { ok: true, durationMs, count, raw, duplicates, conflicts };
  }

  return { inspectSessionRollup };
});
