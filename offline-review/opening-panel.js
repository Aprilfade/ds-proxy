'use strict';

// 只读取整场校正后的汇总与分钟表。换档不重算事件，不改变正在查看的全场。
function mountOpeningPanel(sessions, lengths, visit, ui) {
  const { get, node, svg, sessionName, startInfo, full, duration, rate } = ui;
  let selected;
  let fixed = false;

  // 混用旧文件时，缺少汇总不能被解释成短场或零互动。切档前一次检查所有档位。
  function compatible(s, n) {
    const data = s.openings?.[n];
    const ms = n * 60000;
    if (s.stats.durationMs < ms) return data === null;
    if (data?.durationMs !== ms || !Number.isSafeInteger(data.raw) || !Number.isSafeInteger(data.count)
      || data.raw < data.count || data.count < 0) return false;
    const peak = data.windowPeak;
    if (!data.count) return peak === null;
    return Number.isSafeInteger(peak?.count) && peak.count > 0 && peak.count <= data.count
      && Number.isSafeInteger(peak.startMs) && peak.startMs >= s.startMs
      && peak.endMs === peak.startMs + 60000 && peak.endMs <= s.startMs + ms;
  }

  // 页面口径明确为三档，旧文件缺少最长档时不能静默降低固定门槛。
  const presets = [1, 5, 10];
  if (!Array.isArray(lengths) || lengths.length !== presets.length || !presets.every((n, i) => lengths[i] === n)
    || !sessions.every(s => lengths.every(n => compatible(s, n)))) return false;

  const toggle = get('opening-fixed');
  const scope = get('opening-scope');
  const choices = get('opening-choices');
  const halves = get('opening-halves');
  const halvesLink = get('halves-link');
  let halvesMounted = false;
  let group;
  if (toggle && scope && typeof buildFixedOpenings === 'function') {
    group = buildFixedOpenings(sessions, lengths);
    if (!group) return false;
  }
  const audits = new Map();
  if (typeof buildOpeningAudit === 'function') {
    for (const s of sessions) audits.set(s, buildOpeningAudit(s, lengths));
  }

  function trend(buckets, max) {
    const series = node('div');
    series.className = 'opening-trend';
    series.setAttribute('role', 'img');
    series.setAttribute('aria-label', buckets.map((b, i) => '第 ' + (i + 1) + ' 分钟 ' + b.count + ' 次').join('，'));
    for (const b of buckets) {
      const mark = node('span');
      const bar = svg('svg', { viewBox: '0 0 16 24', 'aria-hidden': 'true', focusable: 'false' });
      const height = b.count * 24 / max;
      bar.append(svg('rect', { x: 1, y: 24 - height, width: 14, height, rx: 2 }));
      mark.append(bar, node('span', b.count));
      series.append(mark);
    }
    return series;
  }

  const back = get('opening-return');
  const position = ui.bindSelection && typeof createSessionPosition === 'function'
    ? createSessionPosition(ui) : null;
  function setReturn(target) {
    back.setAttribute('href', '#' + target);
    back.textContent = target === 'opening-halves' ? '返回前后五分钟变化' : '返回开场对比';
  }

  // 侧栏选场总能在开场表找到对应行，变化表只包含满十分钟的场次。
  if (ui.bindSelection) ui.bindSelection((session, target = 'opening-panel') => {
    position?.select(session);
    setReturn(target);
  });

  function sessionHeading(session, target = 'opening-panel', reasonId) {
    const th = node('th');
    th.setAttribute('scope', 'row');
    const button = node('button', sessionName(session));
    const start = startInfo?.(session);
    button.type = 'button';
    button.setAttribute('aria-label', '查看' + sessionName(session) + ' 全场复盘' + (start ? '，' + start.label : ''));
    button.setAttribute('aria-controls', 'panel');
    if (reasonId) button.setAttribute('aria-describedby', reasonId);
    button.addEventListener('click', () => {
      if (!ui.bindSelection) setReturn(target);
      visit(session, target);
    });
    th.append(button);
    if (start) {
      // 时间与同刻场数已包含在按钮名称内，避免行标题重复播报。
      start.detail.setAttribute('aria-hidden', 'true');
      th.append(start.detail);
    }
    position?.register(session, target, th, button);
    return th;
  }

  function impact(excess) {
    return excess ? '会多计 ' + excess + ' 次' : '次数不变';
  }

  function row(session, index, n, max, audit) {
    const tr = node('tr');
    const minimum = fixed ? group.minutes : n;
    if (!session.openings[minimum]) {
      // 行序号只用于本次渲染的描述关联，不用于选场。
      const reasonId = 'opening-short-' + index;
      const reason = fixed ? '，固定场次要求满 ' : '，不足 ';
      const note = node('td', '观察 ' + duration(session.stats.durationMs) + reason + minimum + ' 分钟，未纳入对比');
      note.setAttribute('id', reasonId);
      note.setAttribute('colspan', '5');
      note.className = 'opening-short';
      tr.append(sessionHeading(session, 'opening-panel', reasonId), note);
      return tr;
    }
    tr.append(sessionHeading(session));
    const opening = session.openings[n];
    const raw = node('td', opening.raw + ' 行');
    const net = node('td', opening.count + ' 次');
    const part = audits.get(session)?.[n];
    if (!part) {
      audit.complete = false;
      raw.append(node('small', '原因待核对'));
    } else {
      audit.duplicates += part.duplicates;
      audit.conflicts += part.conflicts;
      audit.excess += part.excess;
      if (part.duplicates || part.conflicts) {
        raw.append(node('small', '重复 ' + part.duplicates + ' 行'), node('small', '冲突 ' + part.conflicts + ' 行'));
        const note = node('small', impact(part.excess));
        if (part.excess) note.className = 'opening-impact';
        net.append(node('small', '若仅按本档校正'), note);
      }
    }
    const minutes = node('td');
    minutes.append(trend(session.minutes.slice(0, n), max));
    const peak = opening.windowPeak;
    const time = node('td', peak ? peak.count + ' 次 · 开场后 ' + duration(peak.startMs - session.startMs) : '无峰值');
    if (peak) time.append(node('small', full(peak.startMs)));
    tr.append(raw, net, node('td', rate(opening) + ' 次'), minutes, time);
    return tr;
  }

  function byLength(n) {
    const included = sessions.filter(s => s.openings[n]);
    const total = { raw: 0, count: 0, durationMs: 0 };
    let max = 1;
    for (const s of included) {
      total.raw += s.openings[n].raw;
      total.count += s.openings[n].count;
      total.durationMs += s.openings[n].durationMs;
      for (let i = 0; i < n; i++) max = Math.max(max, s.minutes[i].count);
    }
    return { total, size: included.length, max };
  }

  function ratio(total) {
    return total.count + ' 次 / ' + total.durationMs / 60000 + ' 分钟';
  }

  function show(n) {
    selected = n;
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(lengths[i] === n)));
    const { size, total, max } = fixed
      ? { size: group.size, total: group.totals[n], max: Math.max(1, group.max) }
      : byLength(n);
    const label = '前 ' + n + ' 分钟';
    const prefix = fixed ? '固定满 ' + group.minutes + ' 分钟的场次 · ' : '';
    // 排除分项与表格共用同一道纳入条件。缺少任一入选场次时不显示部分合计。
    const audit = { duplicates: 0, conflicts: 0, excess: 0, complete: true };
    const rows = sessions.map((s, i) => row(s, i, n, max, audit));
    let summary = prefix + label + ' · 纳入 ' + size + ' / ' + sessions.length + ' 场';
    if (size) {
      summary += ' · ' + total.raw + ' 行校正为 ' + ratio(total) + ' · 平均每分钟 ' + rate(total) + ' 次';
      if (size === 1) summary += ' · 仅一场完整，无法跨场比较';
    } else {
      summary += fixed ? ' · 无场次满足固定条件，无法计算平均值' : ' · 没有完整观察期，无法计算平均值';
    }
    const scale = fixed ? '三档共用刻度' : '各场使用相同刻度';
    get('opening-caption').textContent = prefix + '各场' + label + ' · UTC+08:00 · 先按整场校正，再统计本档。逐分钟次数从左至右按时间排列，' + scale
      + (position ? '。“正在查看”标出当前全场，未纳入对比的短场也可查看。' : '');
    get('opening-rows').replaceChildren(...rows);
    const status = get('opening-summary');
    status.textContent = summary + '。';
    if (size) {
      const checked = audit.complete && total.raw === total.count + audit.duplicates + audit.conflicts;
      const note = checked
        ? '排除重复 ' + audit.duplicates + ' 行、冲突 ' + audit.conflicts + ' 行。若仅按本档校正，' + impact(audit.excess) + '。'
        : '开场排除原因与截断影响暂无法合计，请核对离线文件版本。';
      status.append(node('small', note));
    }
  }

  // 保留原生按钮与焦点。仅在改变纳入方式时更新档位文字，切档不影响全场页码。
  function setMode(lock) {
    fixed = lock;
    position?.setFixed(fixed);
    toggle.setAttribute('aria-pressed', String(fixed));
    choices.className = fixed ? 'fixed-choices' : '';
    // 第一次固定后才计算。切换累计档位不影响逐场变化表和展开状态。
    if (halves) {
      if (fixed && !halvesMounted && typeof renderOpeningHalves === 'function') {
        renderOpeningHalves(sessions, group, { get, node, rate, ratio, sessionHeading });
        halvesMounted = true;
      }
      halves.hidden = !fixed;
      if (halvesLink) {
        halvesLink.hidden = !fixed;
        if (fixed && get('halves-details')?.hidden) halvesLink.textContent = '查看前后五分钟对比说明';
      }
      if (!fixed) setReturn('opening-panel');
    }
    if (!group.size) {
      scope.textContent = '没有观察满 ' + group.minutes + ' 分钟的场次。' + (fixed ? '取消固定后可按档核对。' : '可按档核对。');
    } else {
      scope.textContent = fixed
        ? '三档均从开场起累计，不能相加。结果仅代表入选场次。再次按下可取消固定。'
        : '默认按所选时长纳入。固定后，三档都只看满 ' + group.minutes + ' 分钟的 ' + group.size + ' 场'
          + (halves && typeof renderOpeningHalves === 'function' ? '，还可分开核对前后五分钟。' : '。');
    }
    buttons.forEach((button, i) => {
      const n = lengths[i];
      button.textContent = n + ' 分钟';
      if (!fixed) return;
      const total = group.totals[n];
      if (group.size) {
        button.append(node('span', ' 每分钟 ' + rate(total) + ' 次'), node('small', ' ' + ratio(total)));
      } else {
        button.append(node('span', ' 无符合条件的场次'));
      }
    });
  }

  const buttons = lengths.map(n => {
    const button = node('button', n + ' 分钟');
    button.type = 'button';
    button.setAttribute('aria-controls', 'opening-results');
    button.addEventListener('click', () => {
      if (selected !== n) show(n);
    });
    return button;
  });
  choices.replaceChildren(...buttons);
  if (group) {
    toggle.textContent = '固定满 ' + group.minutes + ' 分钟的场次';
    setMode(false);
    toggle.addEventListener('click', () => {
      setMode(!fixed);
      show(selected);
    });
    toggle.hidden = false;
  } else if (scope) {
    scope.textContent = '固定场次暂不可用，请核对离线文件版本。仍可按所选时长纳入。';
  }
  if (scope) scope.hidden = false;
  show(5);
  choices.hidden = false;
  get('opening-results').hidden = false;
  back.hidden = false;
  return true;
}
