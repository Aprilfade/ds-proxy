'use strict';

// 只核对匿名分钟汇总和已生成的趋势轴，不读取事件、身份、原文或场次编号。
(function attach(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (root) root.inspectTrendPage = api.inspectTrendPage;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const MINUTE = 60000;
  const LIMIT = Date.UTC(2100, 0, 1);
  const TIMEZONE = 'UTC+08:00';
  const DEFAULT_PAGE_SIZE = 12;

  function fail(reason) {
    return { ok: false, reason };
  }

  function validTime(value) {
    return Number.isSafeInteger(value) && value >= 0 && value <= LIMIT;
  }

  function nonNegativeInteger(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }

  function localStamp(ms) {
    const iso = new Date(ms + 8 * 3600000).toISOString();
    return iso.slice(0, ms % 1000 ? 23 : 19).replace('T', ' ');
  }

  function localDate(stamp) {
    return stamp.slice(0, 10);
  }

  function inspectTrendPage(session, offset, buckets, axis, pageSize = DEFAULT_PAGE_SIZE) {
    if (!session || typeof session !== 'object' || Array.isArray(session)
      || !validTime(session.startMs) || !validTime(session.endMs)
      || session.endMs <= session.startMs || !session.stats
      || typeof session.stats !== 'object' || Array.isArray(session.stats)
      || !Array.isArray(session.minutes) || !Array.isArray(buckets)
      || !axis || typeof axis !== 'object' || Array.isArray(axis)
      || !Number.isSafeInteger(pageSize) || pageSize < 1
      || !Number.isSafeInteger(offset) || offset < 0 || offset % pageSize) {
      return fail('趋势页输入结构无法核对，暂停时间轴。');
    }

    const durationMs = session.endMs - session.startMs;
    const size = Math.ceil(durationMs / MINUTE);
    if (session.stats.durationMs !== durationMs || session.minutes.length !== size
      || offset >= size || buckets.length !== Math.min(pageSize, size - offset)) {
      return fail('趋势页分钟数量或观察时长不一致，暂停时间轴。');
    }
    const correctedTotal = session.stats.count + session.stats.duplicates + session.stats.conflicts;
    if (!nonNegativeInteger(session.stats.raw) || !nonNegativeInteger(session.stats.count)
      || !nonNegativeInteger(session.stats.duplicates) || !nonNegativeInteger(session.stats.conflicts)
      || !Number.isSafeInteger(correctedTotal) || session.stats.raw !== correctedTotal) {
      return fail('趋势页分母守恒无法核对，暂停时间轴。');
    }

    const precise = session.startMs % MINUTE !== 0;
    const starts = [];
    let pageRaw = 0;
    let pageCount = 0;
    for (let index = 0; index < buckets.length; index++) {
      const bucket = buckets[index];
      const absolute = offset + index;
      if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)
        || bucket.startMs !== session.startMs + absolute * MINUTE
        || bucket.endMs !== Math.min(session.endMs, bucket.startMs + MINUTE)
        || !nonNegativeInteger(bucket.raw) || !nonNegativeInteger(bucket.count)
        || !nonNegativeInteger(bucket.duplicates) || !nonNegativeInteger(bucket.conflicts)
        || bucket.raw !== bucket.count + bucket.duplicates + bucket.conflicts) {
        return fail('趋势页分段与场次分钟表错位，暂停时间轴。');
      }
      pageRaw += bucket.raw;
      pageCount += bucket.count;
      if (!Number.isSafeInteger(pageRaw) || !Number.isSafeInteger(pageCount)) {
        return fail('趋势页分母超出安全整数范围，暂停时间轴。');
      }
      starts.push(localStamp(bucket.startMs));
    }
    if (axis.precise !== precise || !Array.isArray(axis.ticks) || axis.ticks.length !== buckets.length
      || typeof axis.period !== 'string' || typeof axis.tail !== 'string') {
      return fail('趋势轴形状无法核对，暂停时间轴。');
    }

    const first = starts[0];
    const last = starts[starts.length - 1];
    const crossesDay = localDate(first) !== localDate(last);
    for (let index = 0; index < starts.length; index++) {
      const stamp = starts[index];
      const expectedDate = crossesDay
        && (!index || localDate(starts[index - 1]) !== localDate(stamp))
        ? localDate(stamp).slice(5)
        : '';
      const expectedTime = stamp.slice(11, precise ? undefined : 16);
      const tick = axis.ticks[index];
      if (!tick || typeof tick !== 'object' || Array.isArray(tick)
        || tick.time !== expectedTime || tick.date !== expectedDate) {
        return fail('趋势轴时间标签与 UTC+08:00 分段边界不一致，暂停时间轴。');
      }
    }

    const lastBucket = buckets[buckets.length - 1];
    const endStamp = localStamp(lastBucket.endMs);
    const until = localDate(first) === localDate(endStamp) ? endStamp.slice(11) : endStamp;
    const expectedPeriod = '本页 ' + first + ' – ' + until + ' · ' + TIMEZONE + ' · 不含终点';
    if (axis.period !== expectedPeriod) return fail('趋势轴时间范围与分钟边界不一致，暂停时间轴。');

    const tailDuration = lastBucket.endMs - lastBucket.startMs;
    const expectedTail = tailDuration < MINUTE
      ? '第 ' + (offset + buckets.length) + ' 段仅 ' + tailDuration / 1000 + ' 秒，按实际次数显示'
      : '';
    if (axis.tail !== expectedTail) return fail('趋势轴尾段实长与观察区间不一致，暂停时间轴。');

    return {
      ok: true,
      denominator: pageCount,
      inputRows: pageRaw,
      timezone: TIMEZONE,
      crossesDay,
      tail: expectedTail
    };
  }

  return { inspectTrendPage };
});
