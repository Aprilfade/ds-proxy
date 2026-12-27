'use strict';

// 只处理匿名合成事件。毫秒时间戳为 UTC，按场次起点分分钟，显示时才加固定偏移。
const ReviewStats = (() => {
  const MINUTE = 60000;
  // 按时长递增，开场各档与全场复用一次时间扫描。
  const OPENING_MINUTES = Object.freeze([1, 5, 10]);
  const LIMITS = Object.freeze({ sessions: 32, events: 50000, minutes: 10080, perSession: 2880 });
  const SESSION_FIELDS = ['id', 'startMs', 'endMs'];
  const EVENT_FIELDS = ['sessionId', 'eventId', 'atMs', 'kind'];
  const KINDS = ['chat', 'gift', 'sc'];
  const validId = n => Number.isSafeInteger(n) && n > 0 && n <= 1000000;
  const validTime = t => Number.isSafeInteger(t) && t >= 0 && t <= Date.UTC(2100, 0, 1);

  function exactFields(row, fields) {
    return !!row && typeof row === 'object' && !Array.isArray(row)
      && Object.keys(row).length === fields.length && fields.every(k => Object.hasOwn(row, k));
  }

  function counters(durationMs) {
    return {
      durationMs, rows: 0, invalid: 0, outside: 0, raw: 0, duplicates: 0,
      conflicts: 0, conflictGroups: 0, count: 0, kinds: { chat: 0, gift: 0, sc: 0 }
    };
  }

  function peak(minutes, key) {
    let best = null;
    minutes.forEach((bucket, index) => {
      const count = bucket[key];
      if (!count) return;
      if (!best || count > best.count) best = { index, count, ties: 1 };
      else if (count === best.count) best.ties++;
    });
    return best;
  }

  // 只在完整的 60 秒窗口中比较。时间为整数毫秒，右端不计入，
  // 覆盖 t 的最早可行起点是 max(开场时间, t + 1 - 60000)。
  // 每个窗口的计数只在新事件进入时上升，起点递增且仅严格更大时更新。
  function sessionWindows(startMs, endMs, times, minutes) {
    const openings = {};
    if (endMs - startMs < MINUTE) {
      for (const n of OPENING_MINUTES) openings[n] = null;
      return { openings, windowPeak: null };
    }
    times.sort((a, b) => a - b);
    let left = 0;
    let right = 0;
    let first = 0;
    let count = 0;
    let start = startMs;

    function advance(until) {
      while (right < times.length && times[right] < until) {
        const from = Math.max(startMs, times[right] + 1 - MINUTE);
        while (times[left] < from) left++;
        right++;
        if (right - left > count) {
          first = left;
          count = right - left;
          start = from;
        }
      }
      return count ? { startMs: start, endMs: start + MINUTE, count } : null;
    }

    // 先按整场隔离冲突。每档截止时 right 等于校正后次数，原始行数取完整分段之和。
    for (const n of OPENING_MINUTES) {
      const durationMs = n * MINUTE;
      const until = startMs + durationMs;
      if (until > endMs) {
        openings[n] = null;
        continue;
      }
      const windowPeak = advance(until);
      const raw = minutes.slice(0, n).reduce((sum, b) => sum + b.raw, 0);
      openings[n] = { durationMs, raw, count: right, windowPeak };
    }
    const windowPeak = advance(endMs);
    if (!windowPeak) return { openings, windowPeak };

    // 只返回有贡献的固定段，最多两段。事件时间数组留在函数内部。
    const parts = [];
    for (let i = first; i < first + count; i++) {
      const index = Math.floor((times[i] - startMs) / MINUTE);
      const last = parts[parts.length - 1];
      if (last && last.index === index) last.count++;
      else parts.push({ index, count: 1 });
    }
    windowPeak.parts = parts;
    return { openings, windowPeak };
  }

  function createSessions(spans) {
    const byId = new Map();
    let size = 0;
    for (const span of spans) {
      if (!exactFields(span, SESSION_FIELDS) || !validId(span.id) || byId.has(span.id)
        || !validTime(span.startMs) || !validTime(span.endMs) || span.endMs <= span.startMs) {
        throw new RangeError('场次编号或时间范围无效');
      }
      const { id, startMs, endMs } = span;
      const length = Math.ceil((endMs - startMs) / MINUTE);
      size += length;
      if (length > LIMITS.perSession || size > LIMITS.minutes) {
        throw new RangeError('观察时长超过离线上限');
      }
      const minutes = Array.from({ length }, (_, i) => ({
        startMs: startMs + i * MINUTE,
        endMs: Math.min(endMs, startMs + (i + 1) * MINUTE),
        raw: 0, count: 0, duplicates: 0, conflicts: 0
      }));
      byId.set(id, { id, startMs, endMs, minutes, stats: counters(endMs - startMs), groups: new Map() });
    }
    return byId;
  }

  function validEvent(row) {
    return exactFields(row, EVENT_FIELDS) && validId(row.eventId)
      && validTime(row.atMs) && KINDS.includes(row.kind);
  }

  function observe(s, row) {
    const { stats } = s;
    stats.rows++;
    if (!validEvent(row)) {
      stats.invalid++;
      return;
    }
    const { eventId, atMs, kind } = row;
    if (atMs < s.startMs || atMs >= s.endMs) {
      stats.outside++;
      return;
    }
    const index = Math.floor((atMs - s.startMs) / MINUTE);
    stats.raw++;
    s.minutes[index].raw++;
    // 不抢先认定第一行正确。一个编号内出现矛盾，连同该编号的重复行一起隔离。
    const group = s.groups.get(eventId);
    if (group) {
      group.size++;
      if (group.atMs !== atMs || group.kind !== kind) {
        // 乱序时也只保留最早一种记录和最早出现矛盾的时刻。同毫秒异类立即冲突。
        group.conflict = true;
        if (atMs < group.atMs) {
          group.secondMs = group.atMs;
          group.atMs = atMs;
          group.kind = kind;
          group.index = index;
        } else if (group.secondMs === undefined || atMs < group.secondMs) {
          group.secondMs = atMs;
        }
      }
    } else {
      s.groups.set(eventId, { atMs, kind, index, size: 1, conflict: false });
    }
  }

  // 先按整场校正结果选窗，再核对同一窗口。相交段可能只有冲突行，没有计入次数。
  function auditWindows(sessions, byId, events) {
    const pending = new Map();
    for (const s of sessions) {
      const peak = s.windowPeak;
      s.windowAudit = null;
      if (!peak) continue;
      const first = Math.floor((peak.startMs - s.startMs) / MINUTE);
      const last = Math.floor((peak.endMs - 1 - s.startMs) / MINUTE);
      const parts = [];
      for (let index = first; index <= last; index++) {
        parts.push({ index, raw: 0, duplicates: 0, conflicts: 0 });
      }
      s.windowAudit = parts;
      if (parts.some(({ index }) => s.minutes[index].raw !== s.minutes[index].count)) {
        pending.set(s.id, s);
      } else {
        for (const p of peak.parts) parts[p.index - first].raw = p.count;
      }
    }
    if (!pending.size) return;

    // 仅回看一次输入。冲突按行自身时刻归窗，不能将整组都记到首次出现的位置。
    for (const row of events) {
      if (!row || !Object.hasOwn(row, 'sessionId')) continue;
      const s = pending.get(row.sessionId);
      if (!s || !validEvent(row) || row.atMs < s.windowPeak.startMs || row.atMs >= s.windowPeak.endMs) continue;
      const index = Math.floor((row.atMs - s.startMs) / MINUTE);
      const part = s.windowAudit[index - s.windowAudit[0].index];
      part.raw++;
      if (byId.get(s.id).groups.get(row.eventId).conflict) part.conflicts++;
    }
    for (const s of pending.values()) {
      // 非冲突的同号行时间完全相同，除去计入次数和冲突行后剩下的都是重复行。
      for (const part of s.windowAudit) {
        const count = s.windowPeak.parts.find(p => p.index === part.index)?.count || 0;
        part.duplicates = part.raw - part.conflicts - count;
      }
    }
  }

  function finish(s, totals) {
    const { id, startMs, endMs, stats, minutes } = s;
    const times = [];
    const openingExcess = {};
    for (const n of OPENING_MINUTES) openingExcess[n] = stats.durationMs >= n * MINUTE ? 0 : null;
    for (const group of s.groups.values()) {
      if (group.conflict) {
        stats.conflicts += group.size;
        stats.conflictGroups++;
        // 仅当截止点前出现过且当时尚无矛盾，截断后校正才会多留一次，重放行不累加。
        for (const n of OPENING_MINUTES) {
          const until = startMs + n * MINUTE;
          if (group.atMs < until && group.secondMs >= until) openingExcess[n]++;
        }
      } else {
        stats.duplicates += group.size - 1;
        stats.count++;
        stats.kinds[group.kind]++;
        minutes[group.index].count++;
        minutes[group.index].duplicates += group.size - 1;
        times.push(group.atMs);
      }
    }
    // 无冲突的同号行一定在同一段。其余有效行都属于冲突组，按各自行的原始分段归还。
    for (const b of minutes) b.conflicts = b.raw - b.count - b.duplicates;
    for (const k of KINDS) totals.kinds[k] += stats.kinds[k];
    for (const k of Object.keys(stats)) {
      if (k !== 'kinds') totals[k] += stats[k];
    }
    stats.perMinute = stats.count * MINUTE / stats.durationMs;
    return {
      id, startMs, endMs, stats, minutes, rawPeak: peak(minutes, 'raw'), peak: peak(minutes, 'count'),
      ...sessionWindows(startMs, endMs, times, minutes), openingExcess
    };
  }

  function summarize(spans, events) {
    if (!Array.isArray(spans) || !Array.isArray(events)
      || spans.length > LIMITS.sessions || events.length > LIMITS.events) {
      throw new RangeError('样本格式无效或数量超过离线上限');
    }
    const byId = createSessions(spans);
    const totals = { ...counters(0), unassigned: 0 };
    for (const row of events) {
      const s = row && Object.hasOwn(row, 'sessionId') && byId.get(row.sessionId);
      if (s) observe(s, row);
      else totals.unassigned++;
    }
    const sessions = Array.from(byId.values())
      .sort((a, b) => a.startMs - b.startMs || a.id - b.id)
      .map(s => finish(s, totals));
    auditWindows(sessions, byId, events);
    totals.rows += totals.unassigned;
    totals.perMinute = totals.durationMs ? totals.count * MINUTE / totals.durationMs : null;
    return { sessions, totals };
  }

  return Object.freeze({ summarize, LIMITS, OPENING_MINUTES });
})();

if (typeof module !== 'undefined') module.exports = ReviewStats;
