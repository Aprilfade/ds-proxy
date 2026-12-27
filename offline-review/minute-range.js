'use strict';

// 只核对目标段。即使横轴不可用，也不能把场内另一段的时刻贴到焦点行上。
const MinuteRange = (() => {
  const minute = 60000;
  const limit = Date.UTC(2100, 0, 1);

  function interval(session, index, bucket) {
    const { startMs, endMs } = session || {};
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)
      || startMs < 0 || endMs <= startMs || endMs > limit
      || !Number.isSafeInteger(index) || index < 0 || index >= Math.ceil((endMs - startMs) / minute)) return null;
    const start = startMs + index * minute;
    const end = Math.min(start + minute, endMs);
    if (bucket?.startMs !== start || bucket.endMs !== end) return null;
    return { startMs: start, endMs: end };
  }

  // 两种表示取自同一份已核对的毫秒值，不依赖宿主时区或本地化格式。
  function point(ms) {
    const stamp = new Date(ms + 8 * 3600000).toISOString().slice(0, ms % 1000 ? 23 : 19);
    return { text: stamp.replace('T', ' '), dateTime: stamp + '+08:00' };
  }

  function describe(session, index, bucket) {
    const span = interval(session, index, bucket);
    if (!span) return null;
    const start = point(span.startMs);
    const end = point(span.endMs);
    // 用真实终点判断是否跨日，午夜即使不计入本段也要写清日期。
    if (start.text.slice(0, 10) === end.text.slice(0, 10)) end.text = end.text.slice(11);
    return { start, end };
  }

  return Object.freeze({ interval, describe });
})();

if (typeof module !== 'undefined') module.exports = MinuteRange;
