'use strict';

// 横轴、表格和固定峰值必须指向同一段，尾段不能按整分补齐。
function matchesTrendTime(session, index, bucket) {
  const start = session.startMs + index * 60000;
  return start < session.endMs && bucket?.startMs === start
    && bucket.endMs === Math.min(start + 60000, session.endMs);
}

// 只读取本页的时间边界，复用逐分钟表的固定时区格式。错位时由页面退回段号。
function buildTrendAxis(session, offset, buckets, full, pageSize = 12) {
  const minute = 60000;
  const { startMs, endMs } = session || {};
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)
    || startMs < 0 || endMs <= startMs || endMs > Date.UTC(2100, 0, 1)
    || !Number.isSafeInteger(pageSize) || pageSize < 1 || !Number.isSafeInteger(offset)
    || offset < 0 || offset % pageSize || !Array.isArray(buckets) || typeof full !== 'function') return null;

  // 整页边界正确仍可能漏掉下一页的短尾段。核对总段数，不遍历其他页。
  const size = Math.ceil((endMs - startMs) / minute);
  if (session.stats?.durationMs !== endMs - startMs || !Array.isArray(session.minutes)
    || session.minutes.length !== size || offset >= size
    || buckets.length !== Math.min(pageSize, size - offset)) return null;
  const precise = startMs % minute !== 0;
  const starts = [];
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    if (!matchesTrendTime(session, offset + i, b)) return null;
    starts.push(full(b.startMs));
  }

  const last = buckets[buckets.length - 1];
  const first = starts[0];
  const end = full(last.endMs);
  const sameDay = (a, b) => a.slice(0, 10) === b.slice(0, 10);
  // 跨日只在每个日期的第一根柱下标日期。午夜终点不产生新的一根柱。
  const twoDays = !sameDay(first, starts[starts.length - 1]);
  const ticks = starts.map((stamp, i) => ({
    time: stamp.slice(11, precise ? undefined : 16),
    date: twoDays && (!i || !sameDay(starts[i - 1], stamp)) ? stamp.slice(5, 10) : ''
  }));
  const until = sameDay(first, end) ? end.slice(11) : end;
  const period = '本页 ' + first + ' – ' + until + ' · UTC+08:00 · 不含终点';
  const duration = last.endMs - last.startMs;
  const tail = duration < minute ? '第 ' + size + ' 段仅 ' + duration / 1000 + ' 秒，按实际次数显示' : '';
  return { ticks, precise, period, tail };
}

if (typeof module !== 'undefined') module.exports = buildTrendAxis;
