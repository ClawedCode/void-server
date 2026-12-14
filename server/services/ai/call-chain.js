// Every AI generation goes through call(): it is the single place that
//  - strips reasoning blocks from the output (returned apart as `reasoning`),
//  - classifies failures ({ kind, retryable, waitMs }),
//  - retries transient failures on the same preset with exponential backoff and jitter,
//  - skips presets cooling down after a rate or usage limit, and walks the preset's explicit fallback chain,
//  - validates image input once and, for a call with images, skips presets that can't see,
//  - writes exactly one usage-ledger line per call.
// Fallbacks only ever come from the preset's own `fallbacks` list, and every hop is logged and returned
// to the caller (`servedBy`, `fallbackFrom`).
const { splitThinking } = require('./think-strip');
const { classifyFailure, RETRYABLE_KINDS, FALLBACK_KINDS, TRUNCATED_STOP } = require('./errors');
const { buildUsageLine } = require('./usage-ledger');
const { DEFAULT_COOLDOWN_MS } = require('./cooldowns');
const { normalizeImages } = require('./images');
const { presetSupportsVision } = require('./vision');

const DEFAULT_POLICY = Object.freeze({
  maxAttempts: 3, // per preset, first try included
  baseDelayMs: 1000,
  maxDelayMs: 10000,
  maxTotalMs: 60000, // no retry starts once the whole call (fallbacks included) would run past this
  maxChain: 6, // the preset plus at most five fallbacks
});

// Fields a provider uses to describe a failure to the classifier; callers don't need them.
const INTERNAL_FIELDS = ['headers', 'errorType', 'errorDetail'];

// Attempt n (1-based) waits base * 2^(n-1), capped, with "equal jitter" (between half and all of it),
// and never less than a wait the server asked for.
const backoffDelay = (attempt, waitMs, policy = DEFAULT_POLICY, random = Math.random) => {
  const exp = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  const jittered = Math.round(exp / 2 + random() * (exp / 2));
  return Math.max(jittered, Number.isFinite(waitMs) ? waitMs : 0);
};

const createCallChain = ({
  providerFor,
  presetOf,
  isReady = async () => ({ ready: true }),
  record = async () => {},
  cooldowns,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  random = Math.random,
  log = console.log,
  policy = DEFAULT_POLICY,
  canSee = (id) => presetSupportsVision(presetOf(id)),
}) => {
  // The preset, then its fallbacks breadth-first (fallbacks of fallbacks after them), each once.
  const expandChain = (presetId) => {
    const out = [];
    const queue = [presetId];
    while (queue.length && out.length < policy.maxChain) {
      const id = queue.shift();
      if (out.includes(id)) continue;
      out.push(id);
      const fallbacks = presetOf(id)?.fallbacks;
      if (Array.isArray(fallbacks)) queue.push(...fallbacks.filter((f) => typeof f === 'string'));
    }
    return out;
  };

  const failureOf = (classified, extra = {}) => ({
    success: false,
    error: classified.message || 'AI call failed',
    kind: classified.kind,
    retryable: classified.retryable,
    ...(classified.waitMs !== undefined && { waitMs: classified.waitMs }),
    ...extra,
  });

  // Provider reply (or thrown error) -> result with reasoning stripped and any failure classified.
  const settle = (raw) => {
    if (raw?.success) {
      const { content, reasoning } = splitThinking(raw.content);
      if (typeof raw.content === 'string' && raw.content.trim() && !String(content ?? '').trim()) {
        const { content: _dropped, ...rest } = raw;
        return { ...rest, success: false, error: 'The model returned only reasoning and no answer', kind: 'truncated', retryable: false };
      }
      // The reasoning travels beside the answer; only chat keeps it (on the reply, never in its text)
      const out = { ...raw, content, ...(reasoning && { reasoning }) };
      if (typeof raw.stopReason === 'string' && TRUNCATED_STOP.test(raw.stopReason)) out.truncated = true;
      return out;
    }
    const failure = raw && typeof raw === 'object' ? raw : { success: false, error: String(raw ?? 'AI call failed') };
    const c = classifyFailure(failure, { now: now() });
    const rest = Object.fromEntries(Object.entries(failure).filter(([k]) => !INTERNAL_FIELDS.includes(k)));
    return failureOf(c, { ...rest, success: false, error: failure.error || c.message || 'AI call failed' });
  };

  const attempt = (provider, prompt, options) => Promise.resolve()
    .then(() => provider.generate(prompt, options))
    .then(settle, (err) => failureOf(classifyFailure(err, { now: now() })));

  // Runs one preset with retries. Returns { result, attempts }.
  const runPreset = async (id, provider, prompt, options, chainStart) => {
    let attempts = 0;
    for (;;) {
      attempts += 1;
      const result = await attempt(provider, prompt, options);
      if (result.success || !RETRYABLE_KINDS.has(result.kind) || attempts >= policy.maxAttempts) {
        return { result, attempts };
      }
      // A usage limit with no stated reset won't clear in seconds: treat it as its default cooldown.
      const wait = result.waitMs ?? (result.kind === 'usage-limit' ? DEFAULT_COOLDOWN_MS['usage-limit'] : undefined);
      const delay = backoffDelay(attempts, wait, policy, random);
      if (now() - chainStart + delay > policy.maxTotalMs) return { result, attempts };
      log(`🔁 AI preset ${id}: ${result.kind}, retry ${attempts + 1}/${policy.maxAttempts} in ${delay}ms`);
      await sleep(delay);
    }
  };

  const cooldownResult = (cd) => failureOf(
    { kind: cd.kind, retryable: true, waitMs: cd.remainingMs, message: `Preset "${cd.presetId}" is cooling down after a ${cd.kind} until ${new Date(cd.until).toISOString()}` },
  );

  const blindResult = (id) => failureOf({
    kind: 'unsupported-input', retryable: false,
    message: `Preset "${id}" can't take images; give it a fallback preset with vision, or send text only`,
  });

  // One ledger line per call, whatever happened.
  const finish = async (presetId, servedBy, result, { start, feature, plugin, attempts, images }) => {
    const preset = presetOf(servedBy);
    const fallbackFrom = servedBy !== presetId ? presetId : undefined;
    if (fallbackFrom && result.success) log(`↪️ AI call for "${presetId}" was served by fallback "${servedBy}"`);
    await record(buildUsageLine({
      ts: new Date(start).toISOString(),
      preset: servedBy,
      backend: preset?.backend,
      harness: preset?.harness,
      model: result.model,
      feature,
      plugin,
      usage: result.usage,
      durationMs: now() - start,
      ok: result.success === true,
      errorKind: result.success ? undefined : result.kind,
      fallbackFrom,
      attempts,
      truncated: result.truncated,
      images,
    }));
    return { ...result, servedBy, ...(fallbackFrom && { fallbackFrom }), attempts };
  };

  // ctx: { feature, fallback: false (only this preset), imageRoots (directories an image `path` may come from) }.
  const call = async (presetId, prompt, options = {}, ctx = {}) => {
    const { feature = ctx.feature || 'other', plugin, images: rawImages, ...providerOptions } = options || {};
    const start = now();
    const imageCount = Array.isArray(rawImages) ? rawImages.length : undefined;
    const checked = normalizeImages(rawImages, ctx.imageRoots ? { roots: ctx.imageRoots } : undefined);
    if (!checked.ok) {
      const invalid = failureOf({ kind: 'unsupported-input', retryable: false, message: checked.error });
      return finish(presetId, presetId, invalid, { start, feature, plugin, attempts: 0, images: imageCount });
    }
    const images = checked.images;
    if (images.length) providerOptions.images = images;
    const chain = ctx.fallback === false ? [presetId] : expandChain(presetId);
    let attempts = 0;
    let last = null;
    let servedBy = presetId;

    for (const [i, id] of chain.entries()) {
      const isFallback = i > 0;
      if (isFallback && !presetOf(id)) {
        log(`⚠️ AI fallback preset "${id}" no longer exists; skipped`);
        continue;
      }
      if (isFallback) {
        const readiness = await isReady(id);
        if (!readiness?.ready) {
          log(`⚠️ AI fallback preset "${id}" is not ready (${readiness?.reason || 'unknown'}); skipped`);
          continue;
        }
      }
      if (images.length && !canSee(id)) {
        log(`🖼️ AI preset "${id}" can't take images; skipped`);
        if (!last) { last = blindResult(id); servedBy = id; }
        continue;
      }
      const cd = cooldowns?.get(id);
      if (cd) {
        log(`⏳ AI preset "${id}" is cooling down (${cd.kind}) for ${Math.ceil(cd.remainingMs / 1000)}s; skipped`);
        if (!last) { last = cooldownResult(cd); servedBy = id; }
        continue;
      }
      const provider = providerFor(id);
      if (!provider) {
        log(`⚠️ AI preset "${id}" is disabled or unavailable; skipped`);
        if (!last) { last = failureOf({ kind: 'unknown', retryable: false, message: `Preset "${id}" is not available` }); servedBy = id; }
        continue;
      }
      if (last && !last.success) log(`↪️ AI fallback: ${servedBy} failed (${last.kind}); trying "${id}"`);

      const run = await runPreset(id, provider, prompt, providerOptions, start);
      attempts += run.attempts;
      last = run.result;
      servedBy = id;
      if (last.success) break;
      cooldowns?.set(id, { kind: last.kind, waitMs: last.waitMs, message: last.error }); // only rate/usage limits stick
      // A model that rejects the images may still have a fallback that sees (blind ones are skipped above).
      const rejectedImages = images.length > 0 && last.kind === 'unsupported-input';
      if (!FALLBACK_KINDS.has(last.kind) && !rejectedImages) break;
    }

    const result = last || failureOf({ kind: 'unknown', retryable: false, message: `Preset "${presetId}" is not available` });
    return finish(presetId, servedBy, result, { start, feature, plugin, attempts, images: imageCount });
  };

  return { call, expandChain };
};

module.exports = { createCallChain, backoffDelay, DEFAULT_POLICY };
