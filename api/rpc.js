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

// functions-src/rpc.js
var rpc_exports = {};
__export(rpc_exports, {
  default: () => handler
});
module.exports = __toCommonJS(rpc_exports);

// functions-src/lib/policy.js
var ALLOWED_METHODS = /* @__PURE__ */ new Set([
  "sendTransaction",
  "getLatestBlockhash",
  "getBalance",
  "getTokenAccountsByOwner",
  "getSignatureStatuses",
  "getAccountInfo",
  "getMultipleAccounts",
  "simulateTransaction"
]);
var MAX_BODY_BYTES = 64 * 1024;
var MAX_BATCH = 10;
function checkRpcBody(body) {
  const items = Array.isArray(body) ? body : [body];
  if (!items.length) return { ok: false, error: "empty batch" };
  if (items.length > MAX_BATCH) return { ok: false, error: `batch > ${MAX_BATCH}` };
  const methods = [];
  for (const it of items) {
    if (!it || typeof it !== "object" || it.jsonrpc !== "2.0" || typeof it.method !== "string") return { ok: false, error: "not JSON-RPC 2.0" };
    if (!ALLOWED_METHODS.has(it.method)) return { ok: false, error: `method not allowed: ${it.method}` };
    if (it.params !== void 0 && !Array.isArray(it.params)) return { ok: false, error: "params must be an array" };
    methods.push(it.method);
  }
  return { ok: true, methods };
}
function makeLimiter({ windowMs = 6e4, max = 240, sendMax = 40 } = {}) {
  const hits = /* @__PURE__ */ new Map();
  return function limit2(ip, methods, now = Date.now()) {
    const h = hits.get(ip) || { all: [], send: [] };
    h.all = h.all.filter((t) => now - t < windowMs);
    h.send = h.send.filter((t) => now - t < windowMs);
    const sends = methods.filter((m) => m === "sendTransaction").length;
    if (h.all.length + methods.length > max || h.send.length + sends > sendMax) {
      hits.set(ip, h);
      return false;
    }
    for (const _ of methods) h.all.push(now);
    for (let i = 0; i < sends; i++) h.send.push(now);
    hits.set(ip, h);
    if (hits.size > 1e4) hits.delete(hits.keys().next().value);
    return true;
  };
}
function clientIp(req) {
  const xf = req.headers["x-forwarded-for"];
  return typeof xf === "string" && xf.split(",")[0].trim() || req.headers["x-real-ip"] || req.socket?.remoteAddress || "unknown";
}
function checkTradeLocalBody(b) {
  if (!b || typeof b !== "object") return "bad body";
  const allowed = ["publicKey", "action", "mint", "amount", "denominatedInSol", "slippage", "priorityFee", "pool"];
  for (const k of Object.keys(b)) if (!allowed.includes(k)) return `field not allowed: ${k}`;
  if (!["buy", "sell"].includes(b.action)) return "action must be buy/sell";
  if (typeof b.publicKey !== "string" || typeof b.mint !== "string") return "publicKey/mint required";
  return null;
}

// functions-src/rpc.js
var limit = makeLimiter();
function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body !== void 0 && req.body !== null && typeof req.body !== "string" && !Buffer.isBuffer(req.body)) return resolve(req.body);
    if (typeof req.body === "string" || Buffer.isBuffer(req.body)) {
      try {
        return resolve(JSON.parse(req.body.toString()));
      } catch {
        return reject(new Error("bad json"));
      }
    }
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString() || "null"));
      } catch {
        reject(new Error("bad json"));
      }
    });
    req.on("error", reject);
  });
}
function send(res, status, obj, extra = {}) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(JSON.stringify(obj));
}
async function handler(req, res) {
  const key = process.env.HELIUS_API_KEY;
  if (req.method === "GET") return send(res, 200, { ok: true, configured: !!key });
  if (req.method !== "POST") return send(res, 405, { error: "POST only" });
  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
  const ip = clientIp(req);
  const url = new URL(req.url, "http://x");
  if (url.searchParams.get("route") === "trade-local") {
    const err = checkTradeLocalBody(body);
    if (err) return send(res, 400, { error: err });
    if (!limit(ip, ["tradeLocal"])) return send(res, 429, { error: "rate limited" });
    const r = await fetch("https://pumpportal.fun/api/trade-local", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    res.statusCode = r.status;
    res.setHeader("content-type", r.headers.get("content-type") || "application/octet-stream");
    res.setHeader("cache-control", "no-store");
    return res.end(buf);
  }
  if (!key) return send(res, 503, { error: "HELIUS_API_KEY not set" });
  const chk = checkRpcBody(body);
  if (!chk.ok) return send(res, 400, { jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32601, message: chk.error } });
  if (!limit(ip, chk.methods)) return send(res, 429, { jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32005, message: "rate limited" } }, { "retry-after": "10" });
  try {
    const r = await fetch(`https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await r.text();
    res.statusCode = r.status;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(text);
  } catch (e) {
    send(res, 502, { jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32603, message: "upstream error" } });
  }
}
