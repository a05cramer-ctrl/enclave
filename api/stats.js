var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// functions-src/stats.js
var stats_exports = {};
__export(stats_exports, {
  default: () => handler
});
module.exports = __toCommonJS(stats_exports);

// functions-src/lib/stats-core.js
var FEE_RATE = 5e-3;
function feeInflows(txs, feeWallet) {
  const out = [];
  for (const t of txs || []) {
    if (t.transactionError) continue;
    let lamports = 0;
    for (const n of t.nativeTransfers || []) if (n.toUserAccount === feeWallet && n.fromUserAccount !== feeWallet) lamports += n.amount || 0;
    if (lamports > 0) out.push({ sig: t.signature, time: t.timestamp, sol: lamports / 1e9 });
  }
  return out;
}
function aggregate(inflows) {
  const fees = inflows.reduce((a, b) => a + b.sol, 0);
  const sorted = [...inflows].sort((a, b) => b.time - a.time);
  return {
    trades: inflows.length,
    fees_sol: +fees.toFixed(9),
    volume_sol: +(fees / FEE_RATE).toFixed(6),
    last_trades: sorted.slice(0, 20)
  };
}
function parseFeeWalletFromConfig(js) {
  const m = String(js).match(/FEE_WALLET\s*:\s*["'`]([1-9A-HJ-NP-Za-km-z]{32,44})["'`]/);
  return m ? m[1] : null;
}

// functions-src/stats.js
var CACHE_MS = 6e4;
var PAGE = 100;
var MAX_PAGES = 30;
var cache = null;
var seen = null;
async function heliusPage(key, wallet, before, until) {
  const u = new URL(`https://api.helius.xyz/v0/addresses/${wallet}/transactions`);
  u.searchParams.set("api-key", key);
  u.searchParams.set("limit", String(PAGE));
  if (before) u.searchParams.set("before", before);
  if (until) u.searchParams.set("until", until);
  const r = await fetch(u);
  if (!r.ok) throw new Error(`helius ${r.status}`);
  return r.json();
}
async function resolveWallet(req) {
  if (process.env.FEE_WALLET) return process.env.FEE_WALLET;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || "https";
  const r = await fetch(`${proto}://${host}/config.js`, { cache: "no-store" });
  return parseFeeWalletFromConfig(await r.text());
}
async function handler(req, res) {
  const json = (status, obj, cc = "no-store") => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", cc);
    res.setHeader("access-control-allow-origin", "*");
    res.end(JSON.stringify(obj));
  };
  const key = process.env.HELIUS_API_KEY;
  if (!key) return json(503, { error: "HELIUS_API_KEY not set" });
  let wallet;
  try {
    wallet = await resolveWallet(req);
  } catch {
    wallet = null;
  }
  if (!wallet) return json(503, { error: "FEE_WALLET not set in config.js" });
  if (cache && cache.wallet === wallet && Date.now() - cache.at < CACHE_MS) return json(200, cache.body, "public, s-maxage=60, stale-while-revalidate=60");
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
    const body = { wallet, ...aggregate(seen.inflows), updated: Math.floor(Date.now() / 1e3), source: "helius enhanced transactions, fee wallet inflows" };
    cache = { at: Date.now(), wallet, body };
    return json(200, body, "public, s-maxage=60, stale-while-revalidate=60");
  } catch (e) {
    if (cache) return json(200, { ...cache.body, stale: true });
    return json(502, { error: "upstream error" });
  }
}
