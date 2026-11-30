// RPC proxy policy: method allowlist, body checks, per-IP rate limit. Pure + testable.
export const ALLOWED_METHODS = new Set([
  'sendTransaction', 'getLatestBlockhash', 'getBalance', 'getTokenAccountsByOwner',
  'getSignatureStatuses', 'getAccountInfo', 'getMultipleAccounts', 'simulateTransaction',
]);
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_BATCH = 10;

/** Validate a parsed JSON-RPC body. Returns { ok, error?, methods[] }. */
export function checkRpcBody(body) {
  const items = Array.isArray(body) ? body : [body];
  if (!items.length) return { ok: false, error: 'empty batch' };
  if (items.length > MAX_BATCH) return { ok: false, error: `batch > ${MAX_BATCH}` };
  const methods = [];
  for (const it of items) {
    if (!it || typeof it !== 'object' || it.jsonrpc !== '2.0' || typeof it.method !== 'string') return { ok: false, error: 'not JSON-RPC 2.0' };
    if (!ALLOWED_METHODS.has(it.method)) return { ok: false, error: `method not allowed: ${it.method}` };
    if (it.params !== undefined && !Array.isArray(it.params)) return { ok: false, error: 'params must be an array' };
    methods.push(it.method);
  }
  return { ok: true, methods };
}

/** Sliding-window limiter, in-memory per function instance. */
export function makeLimiter({ windowMs = 60_000, max = 240, sendMax = 40 } = {}) {
  const hits = new Map(); // ip -> { all: number[], send: number[] }
  return function limit(ip, methods, now = Date.now()) {
    const h = hits.get(ip) || { all: [], send: [] };
    h.all = h.all.filter((t) => now - t < windowMs);
    h.send = h.send.filter((t) => now - t < windowMs);
    const sends = methods.filter((m) => m === 'sendTransaction').length;
    if (h.all.length + methods.length > max || h.send.length + sends > sendMax) { hits.set(ip, h); return false; }
    for (const _ of methods) h.all.push(now);
    for (let i = 0; i < sends; i++) h.send.push(now);
    hits.set(ip, h);
    if (hits.size > 10_000) hits.delete(hits.keys().next().value);
    return true;
  };
}

export function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  return (typeof xf === 'string' && xf.split(',')[0].trim()) || req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
}

// PumpPortal trade-local passthrough body check (fallback only, if the browser can't call it directly due to CORS).
export function checkTradeLocalBody(b) {
  if (!b || typeof b !== 'object') return 'bad body';
  const allowed = ['publicKey', 'action', 'mint', 'amount', 'denominatedInSol', 'slippage', 'priorityFee', 'pool'];
  for (const k of Object.keys(b)) if (!allowed.includes(k)) return `field not allowed: ${k}`;
  if (!['buy', 'sell'].includes(b.action)) return 'action must be buy/sell';
  if (typeof b.publicKey !== 'string' || typeof b.mint !== 'string') return 'publicKey/mint required';
  return null;
}
