'use strict';

const fs = require('node:fs');
const path = require('node:path');

function checkpointFile(dir, roomId) {
  const id = String(roomId || '');
  if (!id || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
    throw new Error('无效的复盘检查点房间 ID');
  }
  return path.join(dir, 'session-' + id + '.json');
}

function validateSnapshot(value, expectedRoomId) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('检查点不是对象');
  if (String(value.roomId) !== String(expectedRoomId)) throw new Error('检查点版本或房间不匹配');
  // 有待发布的下播场次时使用新版封装。每一场都按原格式校验，不能把旧场当成活动场。
  if (value.version === 2) {
    if (!Array.isArray(value.ended) || !value.ended.length) throw new Error('检查点缺少待发布场次');
    const keys = new Set();
    function session(item) {
      if (item?.version !== 1) throw new Error('检查点场次格式无效');
      const valid = validateSnapshot(item, expectedRoomId);
      if (keys.has(valid.stats.startAt)) throw new Error('检查点场次重复');
      keys.add(valid.stats.startAt);
      return valid;
    }
    const active = value.active === null ? null : session(value.active);
    const ended = value.ended.map(item => {
      const valid = session(item);
      if (!Number.isFinite(item.endAt) || item.endAt <= 0) throw new Error('检查点下播时间无效');
      return { ...valid, endAt: item.endAt };
    });
    return { version: 2, roomId: String(expectedRoomId), active, ended };
  }
  if (value.version !== 1) throw new Error('检查点版本或房间不匹配');
  const s = value.stats;
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('检查点缺少场次统计');
  if (s.roomId !== undefined && String(s.roomId) !== String(expectedRoomId)) throw new Error('检查点场次房间不匹配');
  if (!Number.isFinite(s.startAt) || s.startAt <= 0) throw new Error('检查点 startAt 无效');
  for (const key of ['danmu', 'sc', 'scSum', 'gift', 'giftSum', 'guard', 'guardSum', 'violations', 'warns', 'bans']) {
    if (!Number.isFinite(s[key]) || s[key] < 0) throw new Error('检查点字段无效: ' + key);
  }
  if (!Array.isArray(s.userCounts) || !Array.isArray(s.words) ||
      !Array.isArray(s.hours) || s.hours.length !== 24 ||
      !s.userCounts.every(x => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && Number.isFinite(x[1]) && x[1] >= 0) ||
      !s.words.every(x => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && Number.isFinite(x[1]) && x[1] >= 0) ||
      !s.hours.every(x => Number.isFinite(x) && x >= 0)) {
    throw new Error('检查点统计集合无效');
  }
  const usage = value.usage === undefined ? {} : value.usage;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) throw new Error('检查点用量对象无效');
  const normalizedUsage = {};
  for (const key of ['calls', 'in', 'out', 'cost']) {
    const n = usage[key] === undefined ? 0 : usage[key];
    if (!Number.isFinite(n) || n < 0) throw new Error('检查点用量字段无效: ' + key);
    normalizedUsage[key] = n;
  }
  return {
    version: 1,
    roomId: String(value.roomId),
    savedAt: Number.isFinite(value.savedAt) ? value.savedAt : 0,
    usage: normalizedUsage,
    stats: {
      ...s,
      roomId: String(expectedRoomId),
      roomTitle: typeof s.roomTitle === 'string' ? s.roomTitle : '',
      anchorUid: typeof s.anchorUid === 'string' ? s.anchorUid : '',
      userCounts: s.userCounts.map(([k, v]) => [k, v]),
      words: s.words.map(([k, v]) => [k, v]),
      hours: s.hours.slice()
    }
  };
}

function writeCheckpoint(dir, snapshot, fsApi = fs) {
  const valid = validateSnapshot(snapshot, snapshot && snapshot.roomId);
  fsApi.mkdirSync(dir, { recursive: true });
  const target = checkpointFile(dir, valid.roomId);
  const temp = target + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  let fd = null;
  try {
    fd = fsApi.openSync(temp, 'wx');
    fsApi.writeFileSync(fd, JSON.stringify(valid), 'utf8');
    fsApi.fsyncSync(fd);
    fsApi.closeSync(fd);
    fd = null;
    fsApi.renameSync(temp, target);
    try {
      const dirFd = fsApi.openSync(dir, 'r');
      try { fsApi.fsyncSync(dirFd); } finally { fsApi.closeSync(dirFd); }
    } catch (_) { /* 部分平台不支持目录 fsync；文件本身已 fsync */ }
    return true;
  } catch (error) {
    if (fd !== null) { try { fsApi.closeSync(fd); } catch (_) {} }
    try { fsApi.unlinkSync(temp); } catch (_) {}
    throw error;
  }
}

function readCheckpoint(dir, roomId, fsApi = fs) {
  const target = checkpointFile(dir, roomId);
  // existsSync 也会在权限错误时返回 false。仅在文件确实不存在时允许直接开始新场。
  let content;
  try { content = fsApi.readFileSync(target, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  return validateSnapshot(JSON.parse(content), roomId);
}

function createEmptySessionUsage() {
  return { calls: 0, in: 0, out: 0, cost: 0 };
}

function recordSessionUsage(usage, inputTokens, outputTokens, cost, schedule) {
  if (!usage || typeof usage !== 'object') throw new Error('缺少场次用量对象');
  usage.calls = (Number(usage.calls) || 0) + 1;
  usage.in = (Number(usage.in) || 0) + (Number(inputTokens) || 0);
  usage.out = (Number(usage.out) || 0) + (Number(outputTokens) || 0);
  usage.cost = (Number(usage.cost) || 0) + (Number(cost) || 0);
  if (typeof schedule === 'function') schedule();
  return usage;
}

function recordViolationStats(stats, step, schedule) {
  if (!stats || typeof stats !== 'object') throw new Error('缺少场次统计对象');
  stats.violations = (Number(stats.violations) || 0) + 1;
  if (step && (step.hours || step.minutes)) stats.bans = (Number(stats.bans) || 0) + 1;
  else stats.warns = (Number(stats.warns) || 0) + 1;
  if (typeof schedule === 'function') schedule();
  return stats;
}

function removeCheckpoint(dir, roomId, fsApi = fs) {
  const target = checkpointFile(dir, roomId);
  try { fsApi.unlinkSync(target); return true; }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

module.exports = { checkpointFile, validateSnapshot, writeCheckpoint, readCheckpoint, removeCheckpoint, recordViolationStats, recordSessionUsage, createEmptySessionUsage };
