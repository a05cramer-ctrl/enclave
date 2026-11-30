// Tests the BUNDLED functions in api/ (what Vercel runs) with a mocked upstream fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { checkRpcBody, makeLimiter, checkTradeLocalBody } from '../functions-src/lib/policy.js';
import { feeInflows, aggregate, parseFeeWalletFromConfig } from '../functions-src/lib/stats-core.js';

const require = createRequire(import.meta.url);
const rpcMod = require('../api/rpc.js');
const statsMod = require('../api/stats.js');
const rpc = rpcMod.default || rpcMod;
const stats = statsMod.default || statsMod;

function call(handler, { method = 'POST', url = '/api/rpc', body, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { resolve({ status: this.statusCode, headers: this.headers, body: b ? JSON.parse(b.toString()) : null }); } };
    handler({ method, url, body, headers: { 'x-forwarded-for': headers.ip || '1.2.3.4', ...headers }, socket: {} }, res);
  });
}

test('policy: allowlist + batch + shape', () => {
  assert.equal(checkRpcBody({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: ['x'] }).ok, true);
  assert.equal(checkRpcBody({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [] }).ok, true);
  for (const m of ['requestAirdrop', 'getProgramAccounts', 'getSignaturesForAddress', 'getTransaction']) assert.equal(checkRpcBody({ jsonrpc: '2.0', id: 1, method: m }).ok, false, m);
  assert.equal(checkRpcBody(Array(11).fill({ jsonrpc: '2.0', id: 1, method: 'getBalance' })).ok, false);
  assert.equal(checkRpcBody([{ jsonrpc: '2.0', id: 1, method: 'getBalance' }, { jsonrpc: '2.0', id: 2, method: 'getProgramAccounts' }]).ok, false);
  assert.equal(checkRpcBody({ method: 'getBalance' }).ok, false);
  assert.equal(checkTradeLocalBody({ publicKey: 'a', mint: 'b', action: 'buy', amount: 1, secretKey: 'x' }), 'field not allowed: secretKey');
});

test('limiter: per-IP window, separate sendTransaction budget', () => {
  const lim = makeLimiter({ windowMs: 1000, max: 5, sendMax: 2 });
  assert.equal(lim('a', ['sendTransaction'], 0), true);
  assert.equal(lim('a', ['sendTransaction'], 1), true);
  assert.equal(lim('a', ['sendTransaction'], 2), false);
  assert.equal(lim('b', ['sendTransaction'], 2), true, 'other IP unaffected');
  assert.equal(lim('a', ['getBalance', 'getBalance', 'getBalance'], 3), true);
  assert.equal(lim('a', ['getBalance'], 4), false);
  assert.equal(lim('a', ['getBalance'], 1500), true, 'window slides');
});

test('bundled /api/rpc: GET reports config, blocks disallowed methods without calling upstream, forwards allowed', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: 42 } }), { status: 200 }); };
  delete process.env.HELIUS_API_KEY;
  assert.deepEqual((await call(rpc, { method: 'GET' })).body, { ok: true, configured: false });
  assert.equal((await call(rpc, { body: { jsonrpc: '2.0', id: 1, method: 'getBalance', params: [] } })).status, 503);

  process.env.HELIUS_API_KEY = 'test-key';
  assert.deepEqual((await call(rpc, { method: 'GET' })).body, { ok: true, configured: true });
  const bad = await call(rpc, { body: { jsonrpc: '2.0', id: 7, method: 'getProgramAccounts', params: [] } });
  assert.equal(bad.status, 400); assert.match(bad.body.error.message, /not allowed/);
  assert.equal(calls.length, 0);
  const ok = await call(rpc, { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: ['x'] }) });
  assert.equal(ok.status, 200); assert.equal(ok.body.result.value, 42);
  assert.equal(calls.length, 1); assert.match(calls[0].url, /^https:\/\/mainnet\.helius-rpc\.com\/\?api-key=test-key$/);
  assert.equal((await call(rpc, { method: 'PUT' })).status, 405);
  // rate limit: sendTransaction budget 40/min per IP
  let last;
  for (let i = 0; i < 41; i++) last = await call(rpc, { body: { jsonrpc: '2.0', id: i, method: 'sendTransaction', params: ['x'] }, headers: { ip: '9.9.9.9' } });
  assert.equal(last.status, 429);
});

test('stats core: only inflows to the fee wallet count; volume = fees / 0.005', () => {
  const W = 'FeeWa11et1111111111111111111111111111111111';
  const txs = [
    { signature: 's1', timestamp: 100, nativeTransfers: [{ fromUserAccount: 'u1', toUserAccount: W, amount: 1_000_000 }, { fromUserAccount: 'u1', toUserAccount: 'pool', amount: 2e8 }] },
    { signature: 's2', timestamp: 200, nativeTransfers: [{ fromUserAccount: 'u2', toUserAccount: W, amount: 500_000 }] },
    { signature: 's3', timestamp: 300, nativeTransfers: [{ fromUserAccount: W, toUserAccount: 'burner', amount: 9e9 }] },
    { signature: 's4', timestamp: 400, transactionError: { x: 1 }, nativeTransfers: [{ fromUserAccount: 'u3', toUserAccount: W, amount: 9e9 }] },
  ];
  const a = aggregate(feeInflows(txs, W));
  assert.equal(a.trades, 2);
  assert.equal(a.fees_sol, 0.0015);
  assert.equal(a.volume_sol, 0.3);
  assert.deepEqual(a.last_trades.map((t) => t.sig), ['s2', 's1']);
  assert.equal(parseFeeWalletFromConfig('window.ENCLAVE_CFG = { FEE_WALLET: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", }'), '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr');
  assert.equal(parseFeeWalletFromConfig('FEE_WALLET: "",'), null);
});

test('bundled /api/stats: env wallet, Helius pages, caching', async () => {
  const W = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr';
  process.env.HELIUS_API_KEY = 'k'; process.env.FEE_WALLET = W;
  let n = 0;
  globalThis.fetch = async (url) => { n++; assert.match(String(url), /api\.helius\.xyz\/v0\/addresses\/7GCi.*\/transactions/); return new Response(JSON.stringify([{ signature: 'a', timestamp: 1, nativeTransfers: [{ fromUserAccount: 'u', toUserAccount: W, amount: 5_000_000 }] }]), { status: 200 }); };
  const r = await call(stats, { method: 'GET', url: '/api/stats' });
  assert.equal(r.status, 200);
  assert.equal(r.body.trades, 1); assert.equal(r.body.volume_sol, 1); assert.equal(r.body.fees_sol, 0.005);
  await call(stats, { method: 'GET', url: '/api/stats' });
  assert.equal(n, 1, 'second call served from 60s cache');
});
