'use strict';

// 使用 compareFixedPeaks 已逐段核对的整场结果。只缩小比较范围，不截断事件重新校正。
function describePeakTail({ minutes, peak }, comparison) {
  if (!comparison) return null;
  const index = minutes.length - 1;
  const tail = minutes[index];
  const length = tail.endMs - tail.startMs;
  const before = comparison.rawPeak;
  const rawTop = before && tail.raw === before.count;
  const netTop = peak && tail.count === peak.count;
  if (length === 60000 || (!rawTop && !netTop)) return '';

  function rank(top, best) {
    return top ? (best.ties > 1 ? '（并列最高）' : '（最高）') : '';
  }

  const note = '第 ' + (index + 1) + ' 段仅 ' + length / 1000 + ' 秒。校正前 ' + tail.raw + ' 行'
    + rank(rawTop, before) + '，校正后 ' + tail.count + ' 次' + rank(netTop, peak) + '。';
  if (!index) return note + '本场没有完整固定段。';

  // 有完整段达峰时沿用最早段号，尾段并列只扣掉一个并列位置。
  // 仅当尾段独占校正后峰值，才需要在前面的完整段中另找最高次数。
  let best = null;
  if (peak && peak.index < index) {
    best = { index: peak.index, count: peak.count, ties: peak.ties - (netTop ? 1 : 0) };
  } else if (peak) {
    for (let i = 0; i < index; i++) {
      const count = minutes[i].count;
      if (!count) continue;
      if (!best || count > best.count) best = { index: i, count, ties: 1 };
      else if (count === best.count) best.ties++;
    }
  }
  const scope = '只看 ' + index + ' 个完整固定段，';
  if (!best) return note + scope + '校正后无峰值。';
  const where = (best.ties > 1 ? best.ties + ' 段并列，最早' : '') + '第 ' + (best.index + 1) + ' 段';
  return note + scope + '校正后峰值 ' + best.count + ' 次（' + where + '）。';
}

if (typeof module !== 'undefined') module.exports = describePeakTail;
