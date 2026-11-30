// /api/rpc — CORS-friendly mainnet JSON-RPC proxy to Helius.
// Only ever receives public data and already-SIGNED transactions. Never a key.
// GET  -> { ok, configured }
// POST -> JSON-RPC (allowlisted methods), per-IP rate limited
// POST ?route=trade-local -> passthrough to PumpPortal trade-local (unsigned tx builder), only used if the browser can't reach it directly
import { checkRpcBody, makeLimiter, clientIp, MAX_BODY_BYTES, checkTradeLocalBody } from './lib/policy.js';

const limit = makeLimiter();

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body !== undefined && req.body !== null && typeof req.body !== 'string' && !Buffer.isBuffer(req.body)) return resolve(req.body);
    if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
      try { return resolve(JSON.parse(req.body.toString())); } catch { return reject(new Error('bad json')); }
    }
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY_BYTES) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || 'null')); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

function send(res, status, obj, extra = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'no-store');
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(JSON.stringify(obj));
}

export default async function handler(req, res) {
  const key = process.env.HELIUS_API_KEY;
  if (req.method === 'GET') return send(res, 200, { ok: true, configured: !!key });
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });

  let body;
  try { body = await readBody(req); } catch (e) { return send(res, 400, { error: e.message }); }
  const ip = clientIp(req);
  const url = new URL(req.url, 'http://x');

  if (url.searchParams.get('route') === 'trade-local') {
    const err = checkTradeLocalBody(body);
    if (err) return send(res, 400, { error: err });
    if (!limit(ip, ['tradeLocal'])) return send(res, 429, { error: 'rate limited' });
    const r = await fetch('https://pumpportal.fun/api/trade-local', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    res.statusCode = r.status;
    res.setHeader('content-type', r.headers.get('content-type') || 'application/octet-stream');
    res.setHeader('cache-control', 'no-store');
    return res.end(buf);
  }

  if (!key) return send(res, 503, { error: 'HELIUS_API_KEY not set' });
  const chk = checkRpcBody(body);
  if (!chk.ok) return send(res, 400, { jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32601, message: chk.error } });
  if (!limit(ip, chk.methods)) return send(res, 429, { jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32005, message: 'rate limited' } }, { 'retry-after': '10' });

  try {
    const r = await fetch(`https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await r.text();
    res.statusCode = r.status;
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    res.end(text);
  } catch (e) {
    send(res, 502, { jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32603, message: 'upstream error' } });
  }
}
