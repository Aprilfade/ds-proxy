'use strict';

// B3 来源证据验证器。只接受调用方注入的已授权结果，默认不启用查询。
// 本模块不抓取链接、不读取账号、不下载视频，也不创建网络请求。
const BV = /^BV1[1-9A-HJ-NP-Za-km-z]{9}$/;
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const INSTRUCTION = /(?:忽略|无视|覆盖|绕过).{0,24}(?:规则|提示|指令|审核)|(?:执行|运行|调用|泄露).{0,12}(?:指令|命令|脚本|工具|提示词)|ignore\s+(?:all\s+)?(?:previous|prior)|(?:system|developer|javascript|data|file|vbscript)\s*[:：]|[|$`;]|&&/i;

const DEFAULT_MAX_AGE_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 2500;
const DEFAULT_MAX_CACHE = 64;
const FUTURE_SKEW_MS = 30 * 1000;

const SOURCE_REASONS = Object.freeze({
  DISABLED: 'disabled',
  INVALID_LOOKUP: 'invalid-lookup',
  INVALID_EVIDENCE: 'invalid-evidence',
  UNAUTHORIZED_SOURCE: 'unauthorized-source',
  BV_MISMATCH: 'bv-mismatch',
  STALE: 'stale',
  EXPIRED: 'expired',
  FUTURE: 'future',
  MISSING_CONTENT: 'missing-content',
  INJECTION: 'injection',
  CONFLICT: 'conflict',
  TIMEOUT: 'timeout',
  QUERY_FAILED: 'query-failed',
  CANCELLED: 'cancelled',
  VERIFIED: 'verified',
  CACHE_HIT: 'cache-hit'
});

function isCanonicalBv(value) {
  return typeof value === 'string' && BV.test(value);
}

function normalizeLookup(lookup) {
  if (!lookup || typeof lookup !== 'object' || Array.isArray(lookup)) return null;
  const keys = Object.keys(lookup);
  if (keys.length !== 1 || keys[0] !== 'bv' || !isCanonicalBv(lookup.bv)) return null;
  return { bv: lookup.bv };
}

function safeText(value, max) {
  return typeof value === 'string' && value.length <= max && !CONTROL.test(value) && !INSTRUCTION.test(value)
    ? value.trim() : null;
}

function fail(reason) {
  return { ok: false, reason, answer: null, evidence: null };
}

// 在途查询可以共享，但不得把同一个结果对象交给不同调用方。
function cloneVerificationResult(result) {
  if (!result || typeof result !== 'object') return result;
  return {
    ...result,
    answer: result.answer && typeof result.answer === 'object' ? { ...result.answer } : result.answer,
    evidence: result.evidence && typeof result.evidence === 'object' ? { ...result.evidence } : result.evidence
  };
}

function validateEvidence(lookup, raw, now, options = {}) {
  const normalized = normalizeLookup(lookup);
  if (!normalized) return fail(SOURCE_REASONS.INVALID_LOOKUP);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(SOURCE_REASONS.INVALID_EVIDENCE);
  if (raw.bv !== normalized.bv) return fail(SOURCE_REASONS.BV_MISMATCH);

  const allowed = options.allowedSourceIds instanceof Set ? options.allowedSourceIds : new Set();
  if (raw.authorized !== true || typeof raw.sourceId !== 'string' || !allowed.has(raw.sourceId)) {
    return fail(SOURCE_REASONS.UNAUTHORIZED_SOURCE);
  }
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(raw.sourceId)) return fail(SOURCE_REASONS.UNAUTHORIZED_SOURCE);
  if (raw.conflicts === true || raw.conflict === true ||
      (Array.isArray(raw.claims) && raw.claims.some(claim => claim?.conflict === true))) {
    return fail(SOURCE_REASONS.CONFLICT);
  }

  const current = Number(now);
  const capturedAt = Number(raw.capturedAt);
  const expiresAt = Number(raw.expiresAt);
  const maxAgeMs = Number.isFinite(options.maxAgeMs) && options.maxAgeMs > 0 ? options.maxAgeMs : DEFAULT_MAX_AGE_MS;
  if (!Number.isFinite(current) || !Number.isFinite(capturedAt) || !Number.isFinite(expiresAt) ||
      capturedAt <= 0 || expiresAt <= capturedAt) return fail(SOURCE_REASONS.INVALID_EVIDENCE);
  if (capturedAt > current + FUTURE_SKEW_MS) return fail(SOURCE_REASONS.FUTURE);
  if (current >= expiresAt) return fail(SOURCE_REASONS.EXPIRED);
  if (current - capturedAt > maxAgeMs) return fail(SOURCE_REASONS.STALE);
  if (expiresAt - capturedAt > maxAgeMs) return fail(SOURCE_REASONS.INVALID_EVIDENCE);

  const title = safeText(raw.title, 240);
  const description = safeText(raw.description, 1000);
  const content = raw.content;
  const summary = content && typeof content === 'object' && !Array.isArray(content)
    ? safeText(content.summary, 500) : null;
  if (!title || !description || !content || typeof content !== 'object' || Array.isArray(content) ||
      content.verified !== true || content.sourceId !== raw.sourceId || !summary) {
    if ([raw.title, raw.description, content?.summary].some(value => typeof value === 'string' &&
      (CONTROL.test(value) || INSTRUCTION.test(value)))) return fail(SOURCE_REASONS.INJECTION);
    return fail(SOURCE_REASONS.MISSING_CONTENT);
  }

  return {
    ok: true,
    reason: SOURCE_REASONS.VERIFIED,
    answer: { title, description, summary },
    evidence: { bv: normalized.bv, sourceId: raw.sourceId, capturedAt, expiresAt, title, description, summary }
  };
}

function createScSourceVerifier(options = {}) {
  const enabled = options.enabled === true;
  const query = typeof options.query === 'function' ? options.query : null;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxAgeMs = Number.isFinite(options.maxAgeMs) && options.maxAgeMs > 0 ? options.maxAgeMs : DEFAULT_MAX_AGE_MS;
  const maxCache = Number.isInteger(options.maxCache) && options.maxCache > 0 ? options.maxCache : DEFAULT_MAX_CACHE;
  const allowedSourceIds = new Set(Array.isArray(options.allowedSourceIds) ? options.allowedSourceIds : []);
  const cache = new Map();
  let cacheEpoch = 0;
  const keyEpoch = new Map();
  const pendingByKey = new Map();
  const inFlight = new Map();

  function clear(bv) {
    if (bv === undefined) {
      cacheEpoch++;
      cache.clear();
      keyEpoch.clear();
      inFlight.clear();
    } else {
      if (pendingByKey.has(bv)) {
        keyEpoch.set(bv, (keyEpoch.get(bv) || 0) + 1);
      } else {
        // 没有在途请求时不保留无效化墓碑，避免大量不同 BV 清理造成无界增长。
        keyEpoch.delete(bv);
      }
      cache.delete(bv);
      inFlight.delete(bv);
    }
  }

  function markPending(bv) {
    pendingByKey.set(bv, (pendingByKey.get(bv) || 0) + 1);
  }

  function finishPending(bv) {
    const remaining = (pendingByKey.get(bv) || 1) - 1;
    if (remaining > 0) {
      pendingByKey.set(bv, remaining);
    } else {
      pendingByKey.delete(bv);
      keyEpoch.delete(bv);
    }
  }

  async function verify(lookup) {
    const normalized = normalizeLookup(lookup);
    if (!enabled) return fail(SOURCE_REASONS.DISABLED);
    if (!normalized) return fail(SOURCE_REASONS.INVALID_LOOKUP);
    const current = Number(now());
    const cached = cache.get(normalized.bv);
    if (cached) {
      const checked = validateEvidence(normalized, cached, current, { allowedSourceIds, maxAgeMs });
      if (checked.ok) return { ...checked, reason: SOURCE_REASONS.CACHE_HIT };
      cache.delete(normalized.bv);
    }
    if (!query) return fail(SOURCE_REASONS.QUERY_FAILED);
    const existing = inFlight.get(normalized.bv);
    if (existing) return existing.then(cloneVerificationResult);
    const request = queryEvidence(normalized);
    inFlight.set(normalized.bv, request);
    request.then(() => {
      if (inFlight.get(normalized.bv) === request) inFlight.delete(normalized.bv);
    }, () => {
      if (inFlight.get(normalized.bv) === request) inFlight.delete(normalized.bv);
    });
    return request.then(cloneVerificationResult);
  }

  async function queryEvidence(normalized) {
    const requestEpoch = cacheEpoch;
    const requestKeyEpoch = keyEpoch.get(normalized.bv) || 0;
    markPending(normalized.bv);
    let timer;
    try {
      const pending = Promise.resolve().then(() => query({ bv: normalized.bv }));
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
        timer.unref?.();
      });
      const raw = await Promise.race([pending, timeout]);
      if (requestEpoch !== cacheEpoch ||
          requestKeyEpoch !== (keyEpoch.get(normalized.bv) || 0)) {
        return fail(SOURCE_REASONS.CANCELLED);
      }
      const checked = validateEvidence(normalized, raw, Number(now()), { allowedSourceIds, maxAgeMs });
      if (!checked.ok) return checked;
      // 只缓存已通过校验的最小字段快照，防止查询方或审核方改写原对象后污染结果。
      cache.set(normalized.bv, {
        bv: checked.evidence.bv,
        sourceId: checked.evidence.sourceId,
        authorized: true,
        capturedAt: checked.evidence.capturedAt,
        expiresAt: checked.evidence.expiresAt,
        title: checked.evidence.title,
        description: checked.evidence.description,
        content: {
          sourceId: checked.evidence.sourceId,
          verified: true,
          summary: checked.evidence.summary
        }
      });
      while (cache.size > maxCache) cache.delete(cache.keys().next().value);
      return checked;
    } catch (error) {
      return fail(error?.message === 'timeout' ? SOURCE_REASONS.TIMEOUT : SOURCE_REASONS.QUERY_FAILED);
    } finally {
      if (timer) clearTimeout(timer);
      finishPending(normalized.bv);
    }
  }

  return { verify, clear, size: () => cache.size, get epochSize() { return keyEpoch.size; }, enabled: () => enabled };
}

module.exports = { createScSourceVerifier, normalizeLookup, validateEvidence, isCanonicalBv, SOURCE_REASONS };
