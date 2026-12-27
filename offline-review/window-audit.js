'use strict';

// 只读分场汇总。按窗口与固定段的实际交集核对，缺字段或不守恒时保留原峰值定位。
function buildWindowAudit(session) {
  const { windowPeak: peak, windowAudit: audit, minutes, startMs, endMs } = session;
  const minute = 60000;
  if (!peak || !Array.isArray(audit) || !Array.isArray(peak.parts)
    || !Number.isSafeInteger(peak.startMs) || peak.endMs !== peak.startMs + minute
    || peak.startMs < startMs || peak.endMs > endMs) return null;
  const first = Math.floor((peak.startMs - startMs) / minute);
  const last = Math.floor((peak.endMs - 1 - startMs) / minute);
  if (audit.length !== last - first + 1) return null;

  const parts = [];
  let raw = 0;
  let duplicates = 0;
  let conflicts = 0;
  let outside = 0;
  let contributions = 0;
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  for (let i = 0; i < audit.length; i++) {
    const index = first + i;
    const p = audit[i];
    const b = minutes[index];
    const from = startMs + index * minute;
    if (b?.startMs !== from || b.endMs !== Math.min(from + minute, endMs)) return null;
    if (p?.index !== index || ![p.raw, p.duplicates, p.conflicts,
      b.raw, b.count, b.duplicates, b.conflicts].every(valid)) return null;
    const count = p.raw - p.duplicates - p.conflicts;
    if (b.raw !== b.count + b.duplicates + b.conflicts || count < 0 || count > b.count
      || p.duplicates > b.duplicates || p.conflicts > b.conflicts) return null;
    if (b.startMs >= peak.startMs && b.endMs <= peak.endMs && p.raw !== b.raw) return null;
    if (count) {
      const contribution = peak.parts[contributions++];
      if (contribution?.index !== index || contribution.count !== count) return null;
    }
    raw += p.raw;
    duplicates += p.duplicates;
    conflicts += p.conflicts;
    outside += b.duplicates + b.conflicts - p.duplicates - p.conflicts;
    if (p.raw) {
      const detail = b.raw === b.count ? '' :
        '窗内校正前 ' + p.raw + ' 行，重复 ' + p.duplicates + ' 行，冲突 ' + p.conflicts + ' 行';
      parts.push({ index, count, raw: p.raw, detail });
    }
  }
  if (contributions !== peak.parts.length || !contributions || raw - duplicates - conflicts !== peak.count) return null;
  let summary = '窗内校正前 ' + raw + ' 行';
  summary += duplicates || conflicts || outside
    ? '，重复 ' + duplicates + ' 行，冲突 ' + conflicts + ' 行' : '，无排除';
  summary += '，计入 ' + peak.count + ' 次。';
  if (outside) summary += '相交分段在窗外另排除 ' + outside + ' 行。';
  return { summary, parts };
}
