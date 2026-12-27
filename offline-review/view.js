'use strict';

(() => {
  const pageSize = 12;
  const get = id => document.getElementById(id);
  const write = (id, value) => { get(id).textContent = String(value); };
  const pad = n => String(n).padStart(2, '0');
  const sessionName = s => '场次 ' + pad(s.id);
  const local = ms => new Date(ms + 8 * 3600000).toISOString().replace('T', ' ');
  const full = ms => local(ms).slice(0, ms % 1000 ? 23 : 19);
  const day = ms => local(ms).slice(5, 10);
  const clock = ms => full(ms).slice(11, ms % 60000 ? undefined : 16);
  const duration = ms => Math.floor(ms / 60000) + ' 分 ' + (ms % 60000) / 1000 + ' 秒';
  const observation = s => s.stats.durationMs === s.endMs - s.startMs
    ? '观察 ' + duration(s.stats.durationMs) : '观察时长待核对';

  function rate(t) {
    // 用原始次数和毫秒作整数比例舍入，避免先转为浮点小数时丢失半分位。
    const hundredths = Math.floor((t.count * 60000 * 100 + t.durationMs / 2) / t.durationMs);
    if (hundredths === 0 && t.count > 0) {
      // 缺少精细显示组件时仍能确定上界，不把已计入的互动报作零。
      const value = typeof formatSparseRate === 'function' && formatSparseRate(t.count, t.durationMs);
      return value || '不足 0.005';
    }
    return (hundredths / 100).toFixed(2);
  }

  // 单场用分类次数与起止时刻核对，合计用各场次数与区间长度之和核对。
  function checkedRate(t, count, elapsed) {
    if (!Number.isSafeInteger(count) || count < 0 || count !== t.count
      || !Number.isSafeInteger(elapsed) || elapsed <= 0 || elapsed !== t.durationMs) return null;
    return rate(t);
  }

  function showRateNote(id, text) {
    const note = get(id);
    if (!note) return;
    note.textContent = text;
    note.hidden = !text;
  }

  function node(tag, value) {
    const el = document.createElement(tag);
    if (value !== undefined) el.textContent = String(value);
    return el;
  }

  function svg(tag, attrs, text) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    if (text !== undefined) el.textContent = String(text);
    return el;
  }

  // 每段沿用本场统一纵轴，横轴为区间起点。数值和峰值标记另见等价表格。
  function drawChart({ buckets, axis, startIndex }, { step, top }, netOnly) {
    const precise = axis?.precise;
    const stagger = precise && buckets.length > 1;
    const dates = axis?.ticks.some(t => t.date);
    const bottom = stagger ? 228 : 202;
    const width = precise ? 876 : 840;
    const chart = svg('svg', {
      viewBox: '0 0 ' + width + ' ' + (bottom + (dates ? 35 : 12)),
      class: precise ? 'precise' : '', 'aria-hidden': 'true', focusable: 'false'
    });
    const height = count => count * 144 / top;
    const label = (x, y, text, cls = '') =>
      chart.append(svg('text', { x, y, 'text-anchor': 'middle', class: cls }, text));
    for (let i = 0; i <= top / step; i++) {
      const value = i * step;
      const y = 178 - height(value);
      chart.append(svg('line', { x1: 46, y1: y, x2: 836, y2: y, class: 'grid' }));
      label(21, y + 5, value);
    }
    function bar(value, x, width, cls, rx) {
      const h = height(value);
      chart.append(svg('rect', { x, y: 178 - h, width, height: h, rx, class: cls }));
    }
    buckets.forEach((b, i) => {
      const x = 78 + i * 66;
      if (!netOnly) bar(b.raw, x - 19, 17, 'raw-bar', 0);
      bar(b.count, x + (netOnly ? -15 : 2), netOnly ? 30 : 17, 'net-bar', 6);
      const tick = axis?.ticks[i];
      const y = stagger && i % 2 ? bottom : 202;
      // 相邻柱心间隔 66。长刻度错行后同排间隔 132，最宽 96，给相邻引线留出空隙。
      if (stagger) chart.append(svg('line', { x1: x, x2: x, y1: 179, y2: y - 17, class: 'tick-guide' }));
      if (precise) {
        chart.append(svg('text', {
          x, y, class: 'tick', 'text-anchor': 'middle',
          textLength: tick.time.length > 8 ? 96 : 64, lengthAdjust: 'spacingAndGlyphs'
        }, tick.time));
      } else {
        label(x, y, tick ? tick.time : '#' + (startIndex + i + 1), 'tick');
      }
      if (tick?.date) label(x, bottom + 23, tick.date, 'tick-date');
      label(netOnly ? x : x + 10, 170 - height(b.count), b.count, 'value');
    });
    get('chart').replaceChildren(chart);
  }

  function timedBucket(session, index) {
    const bucket = session.minutes[index];
    if (typeof MinuteRange !== 'undefined') return MinuteRange.interval(session, index, bucket);
    return typeof matchesTrendTime === 'function' && matchesTrendTime(session, index, bucket) ? bucket : null;
  }

  function minuteHeading(session, index, bucket) {
    const label = '第 ' + (index + 1) + ' 段 · ';
    if (typeof MinuteRange === 'undefined') {
      // 缺少区间组件时，沿用横轴核对过的起止时刻，保留两端年份。
      const span = timedBucket(session, index);
      return node('th', label + (span ? full(span.startMs) + ' – ' + full(span.endMs) : '时间待核对'));
    }
    const range = MinuteRange.describe(session, index, bucket);
    if (!range) return node('th', label + '时间待核对');
    const th = node('th', label);
    th.append(timeNode(range.start), node('span', ' – '), timeNode(range.end));
    return th;
  }

  function timeNode({ text, dateTime }) {
    const el = node('time', text);
    el.setAttribute('datetime', dateTime);
    return el;
  }

  function validCounts({ raw, count }) {
    return Number.isSafeInteger(raw) && Number.isSafeInteger(count) && count >= 0 && raw >= count;
  }

  function drawTable(buckets, startIndex, session, annotate, audit, peaks, before) {
    const { peak, windowPeak } = session;
    const rows = buckets.map((b, i) => {
      const tr = node('tr');
      const th = minuteHeading(session, startIndex + i, b);
      th.setAttribute('scope', 'row');
      const rank = peaks?.aligned && peaks.ranks.get(startIndex + i);
      if (rank || (peaks === undefined && peak && b.count === peak.count)) {
        tr.className = 'maximum';
        if (rank) th.tabIndex = -1;
        const position = rank && peak.ties > 1 ? ' ' + rank + '/' + peak.ties : '';
        th.append(node('strong', '校正后分段峰值' + position));
      }
      if (before && b.raw === before.count) th.append(node('small', '校正前峰值'));
      const part = (audit?.parts || windowPeak?.parts)?.find(p => p.index === startIndex + i);
      if (part) {
        th.tabIndex = -1;
        th.append(node('strong', '窗内 ' + part.count + ' 次'));
        if (part.detail) th.append(node('small', part.detail));
      }
      if (annotate) annotate(th, b);
      const values = validCounts(b) ? [b.raw, b.count, b.raw - b.count] : ['待核对', '待核对', '待核对'];
      tr.append(th, ...values.map(value => node('td', value)));
      return tr;
    });
    get('minute-rows').replaceChildren(...rows);
  }

  function describePeak(s, verified) {
    function describe(p, unit) {
      if (!p) return '无峰值';
      const b = timedBucket(s, p.index);
      const time = b
        ? (day(s.startMs) === day(s.endMs - 1) ? '' : day(b.startMs) + ' ') + clock(b.startMs)
        : '第 ' + (p.index + 1) + ' 段，时间待核对';
      return time + '（' + p.count + ' ' + unit + (p.ties > 1 ? '，' + p.ties + ' 段并列，取最早' : '') + '）';
    }
    if (!verified) return '校正后分段峰值待核对。请使用同一版本的离线文件。';
    if (!s.stats.raw) return '本场没有符合条件的互动，观察时长仍计入合计分母。';
    const before = s.rawPeak ? ' ' + describe(s.rawPeak, '行') : '待核对';
    return '固定分段校正前峰值' + before + '，校正后' + (s.peak ? '峰值 ' : '') + describe(s.peak, '次') + '。';
  }

  function describeComparison({ rawPeak, firstCount, shared, rebuilt }) {
    const note = rebuilt ? '已按分钟表重算校正前峰值。' : '';
    if (!rawPeak) return note;
    const segment = '第 ' + (rawPeak.index + 1) + ' 段计入 ' + firstCount + ' 次，排除 '
      + (rawPeak.count - firstCount) + ' 行';
    if (rawPeak.ties === 1) return note + '原峰' + segment + (shared ? '，仍为峰值。' : '，不再是峰值。');
    return note + '最早原峰' + segment + '。原峰 ' + rawPeak.ties + ' 段中有 ' + shared + ' 段仍为峰值。';
  }

  // 只在选场时生成一次。缺组件时保留趋势页自身对尾段实长的说明。
  function drawPeakTail(s, comparison) {
    const element = get('peak-tail');
    if (!element) return '';
    let note = '';
    if ((s.endMs - s.startMs) % 60000 && s.stats.raw) {
      note = typeof describePeakTail === 'function' ? describePeakTail(s, comparison) : null;
    }
    element.textContent = note ?? '尾段与固定峰值的关系待核对，请使用同一版本的离线文件。';
    element.hidden = !element.textContent;
    return note;
  }

  function drawSession(s, verified, comparison) {
    const t = s.stats;
    write('session-title', sessionName(s) + ' · 互动概览');
    write('period', full(s.startMs) + ' – ' + full(s.endMs) + ' · ' + observation(s));
    write('count', t.count + ' 次');
    const average = checkedRate(t, t.kinds.chat + t.kinds.gift + t.kinds.sc, s.endMs - s.startMs);
    write('rate', average === null ? '待核对' : average + ' 次');
    get('rate').className = average?.length > 6 ? 'long-rate' : '';
    const peak = verified && s.peak;
    write('peak', peak ? peak.count + ' 次' : (verified ? '无峰值' : '待核对'));
    const peakBucket = peak && timedBucket(s, peak.index);
    const span = get('peak-span');
    if (span) {
      span.textContent = peakBucket && comparison
        ? (peak.ties > 1 ? '最早' : '') + '第 ' + (peak.index + 1) + ' 段 · 段长 '
          + (peakBucket.endMs - peakBucket.startMs) / 1000 + ' 秒'
        : '';
      span.hidden = !span.textContent;
    }
    write('peak-label', '分段峰值开始' + (peakBucket ? ' · ' + day(peakBucket.startMs) : ''));
    write('peak-at', peakBucket ? clock(peakBucket.startMs) : (peak ? '时间待核对' : '—'));
    write('breakdown', '弹幕 ' + t.kinds.chat + ' 次　礼物 ' + t.kinds.gift + ' 次　醒目留言 ' + t.kinds.sc + ' 次');
    write('finding', describePeak(s, verified));
    const detail = comparison && describeComparison(comparison);
    if (detail) get('finding').append(node('strong', detail));
    const pairs = [
      ['本场输入', t.rows + ' 行'], ['格式无效', t.invalid + ' 行'], ['场外', t.outside + ' 行'],
      ['校正前', t.raw + ' 行'], ['重复排除', t.duplicates + ' 行'],
      ['冲突排除', t.conflicts + ' 行 / ' + t.conflictGroups + ' 组'], ['校正后', t.count + ' 次']
    ];
    get('audit').replaceChildren(...pairs.map(([title, value]) => {
      const pair = node('div');
      pair.append(node('dt', title), node('dd', value));
      return pair;
    }));
    return average;
  }

  function mount({ sessions, totals: t }) {
    if (!sessions.length) {
      write('notice', '没有可复盘的场次，无法计算平均值。');
      return;
    }
    const totalRate = checkedRate(t, sessions.reduce((sum, s) => sum + s.stats.count, 0),
      sessions.reduce((sum, s) => sum + (s.endMs - s.startMs), 0));
    const overview = totalRate === null ? '次数或观察时长待核对，无法计算平均值。'
      : t.count + ' 次互动　观察 ' + duration(t.durationMs) + '　平均每分钟 ' + totalRate + ' 次';
    write('overview-title', sessions.length + ' 场合计 · ' + overview);
    const hasShort = sessions.some(s => s.endMs - s.startMs < 60000);
    const shortRates = hasShort && typeof describeShortRates === 'function' ? describeShortRates(sessions, t) : null;
    const fallback = '合计含不足 60 秒的场次，均值按各场实长折算。短场小计待核对。';
    showRateNote('overview-short', hasShort && totalRate !== null ? shortRates?.overview ?? fallback : '');
    write('balance', '输入 ' + t.rows + ' 行 = 计入 ' + t.count + ' + 重复 ' + t.duplicates + ' + 冲突 '
      + t.conflicts + ' + 场外 ' + t.outside + ' + 无效 ' + t.invalid + ' + 无归属 ' + t.unassigned);
    if (typeof renderComposition === 'function') renderComposition(t);
    if (typeof renderSessionRollup === 'function') renderSessionRollup(sessions, t);
    if (typeof renderQuality === 'function') renderQuality(sessions, t);

    let selected;
    let syncOpening;
    let offset;
    let annotate;
    let audit;
    let peaks;
    let comparison;
    let chartPage;
    let scales;
    let netOnly = false;
    let cursor;
    let pageLabel;
    const jump = get('jump');
    const hint = get('peak-hint');
    const back = get('peak-return');
    const toggle = get('net-only');
    const legendRaw = get('legend-raw');
    const scaleNote = get('chart-scale');
    const starts = typeof buildSessionStarts === 'function' ? buildSessionStarts(sessions, full) : null;

    function startInfo(s) {
      const item = starts?.get(s.startMs);
      const text = item?.text ?? full(s.startMs);
      const detail = node('small', '开场 ');
      detail.className = 'session-start';
      if (item) {
        detail.append(timeNode(item));
      } else {
        // 混用旧文件时保留精确时间，不推断有几场同刻开场。
        detail.append(node('span', text));
      }
      const hint = item?.ties > 1 ? '样本中同刻开场 ' + item.ties + ' 场' : '';
      if (hint) detail.append(node('strong', hint));
      const label = '开场 ' + text + ' UTC+08:00' + (hint ? '，' + hint : '');
      return { detail, label };
    }

    const buttons = sessions.map(s => {
      const title = sessionName(s) + ' · ' + s.stats.count + ' 次';
      const button = node('button', title);
      const { detail, label } = startInfo(s);
      const length = observation(s);
      button.type = 'button';
      button.setAttribute('aria-controls', 'panel');
      button.setAttribute('aria-label', title + '，' + label + '，' + length);
      button.append(detail, node('small', length));
      button.addEventListener('click', () => select(s));
      return button;
    });
    get('choices').replaceChildren(...buttons);

    function setScales(rawMax) {
      // 原峰对照和峰值索引各自核过全场计数，任选其一即可。缺件时沿用双柱。
      const available = toggle && legendRaw && scaleNote && typeof buildTrendScales === 'function';
      scales = available && (peaks || comparison) && buildTrendScales(rawMax, selected.peak?.count ?? 0);
      if (!scales) {
        netOnly = false;
        const step = Math.max(1, Math.ceil(rawMax / 4));
        const both = rawMax !== null && Number.isSafeInteger(step * 4)
          ? { step, top: step * 4, label: available ? '计数待核对，暂只显示双柱。' : '' }
          : { label: '分段计数无效，暂停绘图。请核对离线文件版本。' };
        scales = { both };
      }
      if (toggle) toggle.hidden = !scales.net;
    }

    function drawTrend() {
      const scale = netOnly ? scales.net : scales.both;
      if (toggle) toggle.setAttribute('aria-pressed', String(netOnly));
      if (legendRaw) legendRaw.hidden = netOnly;
      if (scaleNote) {
        scaleNote.hidden = !scale.label;
        scaleNote.textContent = scale.label;
      }
      if (scale.top) drawChart(chartPage, scale, netOnly);
      else get('chart').replaceChildren();
      return scale.label;
    }

    // 只换图，不重置横向滚动、明细焦点、折叠状态或各定位按钮的下一处。
    if (toggle) toggle.addEventListener('click', () => {
      if (!scales.net) return;
      const chart = get('chart');
      const left = chart.scrollLeft;
      netOnly = !netOnly;
      const label = drawTrend();
      chart.scrollLeft = left;
      write('feedback', pageLabel + label);
    });

    function showPage(start, { windowText = '', peakTail = '', announce = true } = {}) {
      const { minutes, peak } = selected;
      if (start < 0 || start >= minutes.length) return;
      offset = start;
      const buckets = minutes.slice(start, start + pageSize);
      const end = start + buckets.length;
      let range = '第 ' + (start + 1) + '–' + end + ' 段，共 ' + minutes.length + ' 段';
      if (timedBucket(selected, start) && timedBucket(selected, end - 1)) {
        const first = day(buckets[0].startMs);
        const last = day(buckets[buckets.length - 1].endMs - 1);
        range += ' · ' + (first === last ? first : first + ' 至 ' + last);
      }
      const candidateAxis = typeof buildTrendAxis === 'function'
        ? buildTrendAxis(selected, start, buckets, full, pageSize) : null;
      const axisAudit = candidateAxis && typeof inspectTrendPage === 'function'
        ? inspectTrendPage(selected, start, buckets, candidateAxis, pageSize) : null;
      const axis = axisAudit?.ok ? candidateAxis : null;
      const period = get('trend-period');
      const timing = axis ? axis.period : '时间轴暂不可用，横轴仅显示段号。请核对离线文件版本';
      const tail = axis?.tail ? ' · ' + axis.tail : '';
      if (period) {
        period.textContent = timing;
        if (tail) period.append(node('strong', tail));
      }
      const chartHint = scales.both.top ? ' · 柱顶为校正后次数' : (scaleNote ? '' : ' · ' + scales.both.label);
      write('range', range + chartHint + (period ? '' : ' · ' + timing + tail));
      write('caption', sessionName(selected) + ' · ' + range + ' · UTC+08:00 · 含起点，不含终点 · 排除列含重复与冲突行');
      chartPage = { buckets, axis, startIndex: start };
      const scaleText = drawTrend();
      get('chart').scrollLeft = 0;
      drawTable(buckets, start, selected, annotate, audit, peaks, comparison?.rawPeak);
      get('previous').setAttribute('aria-disabled', String(start === 0));
      get('next').setAttribute('aria-disabled', String(end === minutes.length));
      if (peaks === undefined) {
        jump.setAttribute('aria-disabled', String(!peak || (peak.index >= start && peak.index < end)));
      }
      const page = sessionName(selected) + '，' + range + '。';
      pageLabel = axis ? page : page + timing + '。';
      if (announce) {
        // 缺时间轴时单独播报场次起点，不将它当作未经核对的分钟刻度。
        const startText = !axis && start === 0 ? '开场 ' + full(selected.startMs) + ' UTC+08:00。' : '';
        // 选场时若已说明尾段峰值，避免把本页的同一段时长再读一遍。
        const tailText = peakTail ? '。' + peakTail : tail + '。';
        write('feedback', page + startText + timing + tailText + scaleText + get('finding').textContent + windowText);
      }
    }

    function focusMinute(index, announce) {
      const page = Math.floor(index / pageSize) * pageSize;
      if (page !== offset) showPage(page, { announce });
      get('minute-details').open = true;
      get('minute-rows').children[index - page].children[0].focus();
    }

    function locatePart(index, reason) {
      focusMinute(index, !reason);
      if (reason) write('feedback', sessionName(selected) + '，第 ' + (index + 1) + ' 段，' + reason + '。');
    }

    function labelPeak() {
      const { indices } = peaks;
      const position = indices.length > 1 ? ' ' + (cursor + 1) + '/' + indices.length : '';
      jump.textContent = '定位峰值' + position + ' · 第 ' + (indices[cursor] + 1) + ' 段';
    }

    function resetPeaks(s) {
      // 缺组件时沿用原来的最早峰翻页。汇总有矛盾时不猜测目标段。
      peaks = typeof buildPeakIndex === 'function' ? buildPeakIndex(s) : undefined;
      cursor = 0;
      const size = peaks?.aligned ? peaks.indices.length : 0;
      if (back) back.hidden = !size;
      if (hint) {
        let text = '';
        if (peaks === null || peaks?.aligned === false) text = '分段时间或计数与汇总不符，暂停峰值定位。请核对离线文件版本。';
        else if (peaks === undefined && s.peak) text = '仅可跳至最早峰所在页。请核对离线文件版本。';
        else if (size > 1) text = '按时间循环查看校正后并列峰值。概览保留最早峰时。';
        hint.hidden = !text;
        hint.textContent = text;
      }
      jump.setAttribute('aria-disabled', String(!size));
      if (size) labelPeak();
      else jump.textContent = peaks === undefined && s.peak ? '最早峰所在页' : '定位分段峰值';
    }

    function locatePeak() {
      if (peaks === undefined && selected.peak) {
        const target = Math.floor(selected.peak.index / pageSize) * pageSize;
        if (target !== offset) showPage(target);
        return;
      }
      if (!peaks?.aligned || !peaks.indices.length) return;
      const { indices } = peaks;
      const index = indices[cursor];
      const b = selected.minutes[index];
      focusMinute(index, false);
      const order = indices.length > 1 ? indices.length + ' 段并列，第 ' + (cursor + 1) + ' 处，' : '';
      const length = b.endMs - b.startMs;
      const tail = length < 60000 ? '仅 ' + length / 1000 + ' 秒，' : '，';
      write('feedback', pageLabel + '校正后分段峰值，' + order + '第 ' + (index + 1) + ' 段' + tail
        + full(b.startMs) + ' UTC+08:00，校正前 ' + b.raw + ' 行，计入 ' + b.count + ' 次，排除 ' + (b.raw - b.count) + ' 行。');
      cursor = (cursor + 1) % indices.length;
      labelPeak();
    }

    function select(s, source) {
      // 仅在选场时核对一次。汇总字段错位时，各区域共用从分钟表复核的原峰，不改输入。
      comparison = typeof compareFixedPeaks === 'function' ? compareFixedPeaks(s) : null;
      let before = s.rawPeak;
      let chartMax;
      if (comparison) {
        if (comparison.rebuilt) before = comparison.rawPeak;
        chartMax = before?.count || 0;
      } else {
        // 无法比较时只核对原有说明。纵轴仍按全场行数定标，不把较晚的并列段当作首峰。
        chartMax = 0;
        let first = -1;
        let ties = 0;
        for (let i = 0; i < s.minutes.length; i++) {
          const b = s.minutes[i];
          // 即使损坏的分段在另一页，也不能据此为整场定标。
          if (!validCounts(b)) {
            chartMax = null;
            break;
          }
          const raw = b.raw;
          if (raw > chartMax) {
            chartMax = raw;
            first = i;
            ties = 1;
          } else if (raw && raw === chartMax) ties++;
        }
        if (before && (!chartMax || before.count !== chartMax || before.index !== first || before.ties !== ties)) before = null;
      }
      // null 为无峰，undefined 为旧版缺字段。只有正值候选需要核对，所有展示共用同一结论。
      let issue = null;
      if (s.windowPeak != null) {
        issue = typeof windowPeakIssue === 'function' ? windowPeakIssue(s, comparison && s.peak)
          : '缺少连续峰核对组件，请使用同一版本的离线文件';
      }
      selected = !issue && before === s.rawPeak ? s : {
        id: s.id, startMs: s.startMs, endMs: s.endMs, stats: s.stats, minutes: s.minutes,
        peak: s.peak, rawPeak: before, windowPeak: issue ? undefined : s.windowPeak,
        windowAudit: issue ? undefined : s.windowAudit
      };
      buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(sessions[i] === s)));
      // 用原场次关联两张表，不能传给它们为峰值说明临时修正的副本。
      syncOpening?.(s, source);
      resetPeaks(s);
      setScales(chartMax);
      const sessionRate = drawSession(selected, peaks !== null, comparison);
      const peakTail = drawPeakTail(selected, peaks === null ? null : comparison);
      if (get('correction-panel') && typeof renderCorrectionPanel === 'function') {
        annotate = renderCorrectionPanel(selected, locatePart, { get, node });
      }
      // 整段原因缺失或核对失败时，不展示依赖这些分项的窗内说明。
      const complete = annotate || (!s.stats.duplicates && !s.stats.conflicts);
      audit = selected.windowPeak && complete && get('window-audit') && typeof buildWindowAudit === 'function'
        ? buildWindowAudit(selected) : null;
      const windowText = renderWindowPanel(selected, full, locatePart, audit, peaks !== null, issue);
      // 使用原场次对象匹配说明，避免同刻开场或修正峰值的视图副本串场。
      const short = sessionRate !== null && s.stats.durationMs < 60000;
      showRateNote('rate-note', short
        ? shortRates?.notes.get(s) ?? '本场不足 60 秒，每分钟均值按实长折算。' : '');
      // 实长在趋势或尾段说明中已有播报，这里只补充折算口径。
      const average = '平均每分钟' + get('rate').textContent + (short ? '，按实长折算。' : '。');
      const warning = peakTail === null ? get('peak-tail').textContent : '';
      showPage(0, { peakTail, windowText: average + warning + windowText });
    }

    get('previous').addEventListener('click', () => showPage(offset - pageSize));
    get('next').addEventListener('click', () => showPage(offset + pageSize));
    jump.addEventListener('click', locatePeak);
    if (get('opening-panel')) {
      const ready = typeof mountOpeningPanel === 'function'
        && mountOpeningPanel(sessions, ReviewStats.OPENING_MINUTES, (s, source) => {
          select(s, source);
          get('panel').focus();
        }, {
          get, node, svg, sessionName, startInfo, full, duration, rate,
          bindSelection(fn) { syncOpening = fn; }
        });
      if (!ready) {
        write('opening-summary', '开场对比暂不可用，请使用同一版本的离线文件。下方仍可查看全场复盘。');
      }
    }
    select(sessions[0]);
    get('review').hidden = false;
    get('notice').hidden = true;
  }

  try {
    const { spans, events } = makeReviewSample();
    mount(ReviewStats.summarize(spans, events));
  } catch {
    get('review').hidden = true;
    write('notice', '无法生成复盘。请确认同目录文件版本一致、合成场次有效且样本未超限。');
  }
})();
