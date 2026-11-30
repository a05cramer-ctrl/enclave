# ENCLAVE ($ENCLAVE)

An AI trading bot that runs 100% inside your browser tab. Your key never leaves the tab.

- **Model**: WebLLM `@mlc-ai/web-llm@0.2.89`. It runs `Qwen2.5-1.5B-Instruct-q4f16_1-MLC` on WebGPU, or `-q4f32_1-MLC` if the GPU lacks `shader-f16`. It runs inside a Web Worker. The weights come from huggingface.co and the GPU kernels from raw.githubusercontent.com (mlc-ai). The browser caches both after the first load. The model only *parses* the rule into JSON. Output is grammar-constrained with `response_format: {type:"json_object", schema}`. A strict validator checks it and allows one retry. Without WebGPU, an in-tab pattern parser takes over.
- **Wallet**: the keypair is generated in the tab and stored in IndexedDB, encrypted with AES-GCM-256 and PBKDF2-SHA256 (600k iterations). There is also Phantom mode, where each trade pops Phantom.
- **Data**: PumpPortal websocket (`subscribeNewToken`, `subscribeMigration`, `subscribeTokenTrade`). SOL price comes from Jupiter lite-api v3, with CoinGecko as fallback.
- **Trades**: PumpPortal `trade-local` returns an unsigned tx. Before anything is signed, the **inspector** checks it: known programs only, no Assign/Approve, and a top-level SOL-out limit. Then the **0.5% fee transfer is appended inside the same tx**: decompile, add the transfer, recompile with the same ALTs, then a self-check. If the result is over 1232 bytes, the fee goes as a separate tx right after. The tab wallet signs locally and sends via RPC.
- **Proof**: the Network panel wraps fetch, WebSocket and XHR, and also shows the browser's resource timeline. A **canary** blocks any outgoing request that contains the secret key (base58, base64, byte list, raw bytes, or the 32-byte seed). vercel.json sets a CSP whose `connect-src` allows only the hosts listed below.

## Layout
```
public/            static site (index.html, style.css, config.js, brand/, assets/app.js, assets/llm-worker.js)
api/rpc.js         bundled function: Helius JSON-RPC proxy (allowlist + per-IP rate limit) + trade-local CORS fallback
api/stats.js       bundled function: fee-wallet inflows → {trades, volume_sol, fees_sol, last_trades}
src/               front-end source (bundled by esbuild)
  lib/             pure, unit-tested: rule.js engine.js guard.js fee.js txfee.js inspect.js vault.js db.js
functions-src/     function source (bundled to api/ as self-contained CommonJS)
test/              node:test suites (34 tests)
scripts/bundle.mjs esbuild for front-end + functions
```

## Commands
```
npm i
npm run bundle     # rebuilds public/assets/* and api/*.js  (never named "build")
npm test
```
Commit the bundled `public/assets/*` and `api/*.js`. Vercel has no build step: it serves `public/` and runs `api/*.js`.

## Config
`public/config.js` is public and must never hold secrets:
- `FEE_WALLET`: the public address that receives the 0.5% (buys and burns $ENCLAVE). **While it is empty, the app refuses to arm rules.**
- `MODEL_ID` (optional): overrides the WebLLM model, e.g. `Qwen3.5-2B-q4f16_1-MLC`, which is in the 0.2.89 prebuilt list.
- `RPC_FALLBACK`: used when `/api/rpc` has no Helius key.
- `EXTRA_PROGRAMS`: extra program ids the inspector may sign for.

See BACKEND.md for env vars.

## Hard caps (in code, not the model)
- Max 1 SOL per trade by default. The user can raise it, but never above the wallet balance.
- The buy is clamped to (balance − 0.01 SOL reserve) / 1.005.
- Max trades per hour (default 10). Exits are exempt.
- One in-flight trade per mint.
- STOP disarms everything.
- After a reload, rules come back **disarmed**.
