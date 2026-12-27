'use strict';

// 固定场次已核对累计档位。只用整场校正过的分钟表，不能分两次去重。
function buildOpeningHalves(sessions, group) {
  const minute = 60000;
  const half = 5 * minute;
  const fields = ['raw', 'count', 'duplicates', 'conflicts'];
  const empty = durationMs => ({ raw: 0, count: 0, duplicates: 0, conflicts: 0, durationMs });
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const add = (to, from) => {
    for (const key of fields) to[key] += from[key];
  };
  const matches = (part, opening) => part.count === opening?.count
    && part.raw === opening.raw && part.durationMs === opening.durationMs;
  const combined = (a, b) => ({ raw: a.raw + b.raw, count: a.count + b.count, durationMs: a.durationMs + b.durationMs });

  if (!Array.isArray(sessions) || group?.minutes !== 10 || !valid(group.size)) return null;
  const duration = group.size * half;
  const first = empty(duration);
  const second = empty(duration);
  const rows = [];
  let increased = 0;
  let unchanged = 0;
  let decreased = 0;
  for (const [index, s] of sessions.entries()) {
    if (!valid(s?.startMs) || !valid(s.endMs)) return null;
    const length = s.endMs - s.startMs;
    if (length <= 0 || length !== s.stats?.durationMs) return null;
    if (length < 2 * half) continue;
    if (!Array.isArray(s.minutes) || s.minutes.length !== Math.ceil(length / minute)) return null;
    const a = { ...empty(half), peak: null };
    const b = { ...empty(half), peak: null };
    const total = empty(length);

    // 核对整场分项，防止混用文件时把缺失的排除原因当成零。
    for (const [i, bucket] of s.minutes.entries()) {
      const start = s.startMs + i * minute;
      if (bucket?.startMs !== start || bucket.endMs !== Math.min(start + minute, s.endMs)
        || !fields.every(k => valid(bucket[k]))
        || bucket.raw !== bucket.count + bucket.duplicates + bucket.conflicts) return null;
      // 同号重放与保留的那一次必在同一毫秒。没有计入次数的段不可能有重复行。
      if (bucket.duplicates && !bucket.count) return null;
      add(total, bucket);
      if (i >= 10) continue;
      const part = i < 5 ? a : b;
      add(part, bucket);
      const count = bucket.count;
      if (!count) continue;
      if (!part.peak || count > part.peak.count) part.peak = { minute: i + 1, count, ties: 1 };
      else if (count === part.peak.count) part.peak.ties++;
    }
    if (!fields.every(k => valid(total[k]) && total[k] === s.stats[k])
      || !matches(a, s.openings?.[5]) || !matches(combined(a, b), s.openings?.[10])) return null;
    add(first, a);
    add(second, b);
    if (b.count > a.count) increased++;
    else if (b.count < a.count) decreased++;
    else unchanged++;
    // 只保留原表下标用于跳转，不复制场次、事件标识或绝对时间。
    rows.push({ index, first: a, second: b });
  }

  if (rows.length !== group.size || !matches(first, group.totals?.[5])
    || !matches(combined(first, second), group.totals?.[10])) return null;
  return { first, second, increased, unchanged, decreased, rows };
}

function renderOpeningHalves(sessions, group, { get, node, rate, ratio, sessionHeading }) {
  const result = buildOpeningHalves(sessions, group);
  if (!result) return;
  const summary = get('halves-summary');
  const { rows, first, second, increased, unchanged, decreased } = result;
  if (!rows.length) {
    summary.textContent = '没有观察满 10 分钟的场次，无法比较前后五分钟。';
    return;
  }

  function change(a, b) {
    const diff = b.count - a.count;
    if (!diff) return '持平';
    return (diff > 0 ? '增加 ' : '减少 ') + Math.abs(diff) + ' 次';
  }

  function correction(part) {
    return '校正前 ' + part.raw + ' 行 · 重复 ' + part.duplicates + ' 行 · 冲突 ' + part.conflicts + ' 行';
  }

  function metric(label, part) {
    const block = node('div');
    block.append(node('span', label), node('strong', '每分钟 ' + rate(part) + ' 次'),
      node('p', '计入 ' + ratio(part)), node('small', correction(part)));
    return block;
  }

  function cell(part) {
    const td = node('td', ratio(part));
    const p = part.peak;
    const ties = p && p.ties > 1 ? '（' + p.ties + ' 段并列）' : '';
    const peak = p ? '峰值第 ' + p.minute + ' 分钟 ' + p.count + ' 次' + ties : '无峰值';
    td.append(node('small', correction(part)), node('small', peak));
    return td;
  }

  let note = '';
  if (increased && decreased) note = first.count === second.count ? '各场增减正好抵消。' : '各场变化方向不同。';
  summary.textContent = '固定 ' + rows.length + ' 场 · 后五分钟与前五分钟相比，合计' + change(first, second)
    + ' · 增加 ' + increased + ' 场，持平 ' + unchanged + ' 场，减少 ' + decreased + ' 场。' + note;
  get('halves-values').replaceChildren(metric('第 1–5 分钟', first), metric('第 6–10 分钟', second));
  get('halves-rows').replaceChildren(...rows.map(r => {
    const tr = node('tr');
    tr.append(sessionHeading(sessions[r.index], 'opening-halves'), cell(r.first), cell(r.second),
      node('td', change(r.first, r.second)));
    return tr;
  }));
  get('halves-details').hidden = false;
}

if (typeof module !== 'undefined') module.exports = buildOpeningHalves;
