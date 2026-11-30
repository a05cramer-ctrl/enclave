// /api/stats — public, on-chain-verifiable counter: reads the FEE_WALLET's
// incoming SOL via Helius, never trusts the tab. Cached 60 s.
// Fee wallet: env FEE_WALLET if set, else read from this deployment's /config.js.
import { feeInflows, aggregate, parseFeeWalletFromConfig } from './lib/stats-core.js';

const CACHE_MS = 60_000;
const PAGE = 100;
const MAX_PAGES = 30;
let cache = null;          // { at, wallet, body }
let seen = null;           // { wallet, newestSig, inflows: [] } — incremental across warm invocations

async function heliusPage(key, wallet, before, until) {
  const u = new URL(`https://api.helius.xyz/v0/addresses/${wallet}/transactions`);
  u.searchParams.set('api-key', key);
  u.searchParams.set('limit', String(PAGE));
  if (before) u.searchParams.set('before', before);
  if (until) u.searchParams.set('until', until);
  const r = await fetch(u);
  if (!r.ok) throw new Error(`helius ${r.status}`);
  return r.json();
}

async function resolveWallet(req) {
  if (process.env.FEE_WALLET) return process.env.FEE_WALLET;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const r = await fetch(`${proto}://${host}/config.js`, { cache: 'no-store' });
  return parseFeeWalletFromConfig(await r.text());
}

export default async function handler(req, res) {
  const json = (status, obj, cc = 'no-store') => {
    res.statusCode = status; res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', cc);
    res.setHeader('access-control-allow-origin', '*');
    res.end(JSON.stringify(obj));
  };
  const key = process.env.HELIUS_API_KEY;
  if (!key) return json(503, { error: 'HELIUS_API_KEY not set' });
  let wallet;
  try { wallet = await resolveWallet(req); } catch { wallet = null; }
  if (!wallet) return json(503, { error: 'FEE_WALLET not set in config.js' });

  if (cache && cache.wallet === wallet && Date.now() - cache.at < CACHE_MS) return json(200, cache.body, 'public, s-maxage=60, stale-while-revalidate=60');

  try {
    if (!seen || seen.wallet !== wallet) seen = { wallet, newestSig: null, inflows: [] };
    const fresh = [];
    let before = null, newest = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await heliusPage(key, wallet, before, seen.newestSig);
      if (!Array.isArray(page) || !page.length) break;
      if (!newest) newest = page[0].signature;
      fresh.push(...feeInflows(page, wallet));
      before = page[page.length - 1].signature;
      if (page.length < PAGE) break;
    }
    if (newest) seen.newestSig = newest;
    seen.inflows = [...fresh, ...seen.inflows];
    const body = { wallet, ...aggregate(seen.inflows), updated: Math.floor(Date.now() / 1000), source: 'helius enhanced transactions, fee wallet inflows' };
    cache = { at: Date.now(), wallet, body };
    return json(200, body, 'public, s-maxage=60, stale-while-revalidate=60');
  } catch (e) {
    if (cache) return json(200, { ...cache.body, stale: true });
    return json(502, { error: 'upstream error' });
  }
}
