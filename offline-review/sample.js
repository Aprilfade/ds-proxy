'use strict';

// 固定匿名样本。每场重新编号，不包含账号、原文或金额。
function makeReviewSample() {
  const spans = [];
  const events = [];

  function addSession(id, startMs, counts, lastSeconds = 60, burstAt = -1) {
    const endMs = startMs + ((counts.length - 1) * 60 + lastSeconds) * 1000;
    spans.push({ id, startMs, endMs });
    let eventId = 0;
    counts.forEach((n, m) => {
      const at = startMs + m * 60000;
      const width = Math.min(60000, endMs - at);
      for (let i = 0; i < n; i++) {
        eventId++;
        const kind = eventId % 17 === 0 ? 'sc' : eventId % 6 === 0 ? 'gift' : 'chat';
        // 指定边界两侧各半分钟内集中互动，保留原有每分钟总量。
        let offset = Math.floor(i * width / n);
        if (m === burstAt - 1) offset = 30000 + Math.floor(i * 30000 / n);
        if (m === burstAt) offset = Math.floor((i + 1) * 30000 / n) - 1;
        events.push({ sessionId: id, eventId, atMs: at + offset, kind });
      }
    });
  }

  const start = Date.UTC(2026, 5, 12, 15, 56);
  addSession(1, start, [3, 6, 4, 7, 10, 8, 6, 12, 18, 11, 8, 3], 30, 8);
  // 第 2 分钟出现重放，另有一组同号异时冲突和一条刚好落在结束时的记录。
  const replay = events[3];
  for (let i = 0; i < 18; i++) events.push({ ...replay });
  events.push({ ...replay, eventId: 101, atMs: start + 4 * 60000 });
  events.push({ ...replay, eventId: 101, atMs: start + 7 * 60000 });
  events.push({ ...replay, atMs: spans[0].endMs });

  addSession(2, Date.UTC(2026, 5, 13, 10, 30),
    [2, 0, 3, 1, 2, 5, 4, 6, 4, 5, 7, 8, 9, 15, 6, 3, 8, 10, 8, 15, 6, 3, 1, 0], 60, 12);
  events.push({ ...replay, sessionId: 2, eventId: 0 });
  addSession(3, Date.UTC(2026, 5, 14, 2, 0), [0, 0, 0, 0, 0, 0]);
  events.push({ ...replay, sessionId: 4 });
  return { spans, events };
}

if (typeof module !== 'undefined') module.exports = makeReviewSample;
