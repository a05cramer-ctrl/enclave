# ENCLAVE backend

Two tiny Vercel functions. **Neither ever receives a private key.**

## Env vars
| var | required | what |
|---|---|---|
| `HELIUS_API_KEY` | yes (for /api/rpc and /api/stats) | Helius mainnet key. Without it, the front-end uses `RPC_FALLBACK` from the browser and the counter shows "offline". |
| `FEE_WALLET` | no | Overrides the fee wallet for /api/stats. If unset, /api/stats reads it from this deployment's `/config.js`. |

`public/config.js` → `FEE_WALLET` must be set to a real public address before anyone can arm a rule.

## /api/rpc
- `GET` returns `{ ok, configured }`. The front-end uses this to decide between the proxy and the public RPC.
- `POST` takes JSON-RPC 2.0 (single or batch ≤ 10) and forwards it to `https://mainnet.helius-rpc.com/?api-key=…`.
  - Allowlist: `sendTransaction, getLatestBlockhash, getBalance, getTokenAccountsByOwner, getSignatureStatuses, getAccountInfo, getMultipleAccounts, simulateTransaction`. `getAccountInfo` covers `getAddressLookupTable`.
  - Rate limit per IP: 240 calls/min, of which at most 40 `sendTransaction`/min. The limit is in-memory per instance, so it is best-effort.
  - Body limit: 64 KB.
- `POST ?route=trade-local` passes through to PumpPortal trade-local. It only accepts `publicKey, action, mint, amount, denominatedInSol, slippage, priorityFee, pool`. The browser uses it only if a direct call fails (CORS).

## /api/stats
Reads the fee wallet's transactions from Helius (`/v0/addresses/{wallet}/transactions`, ≤ 30 pages × 100), using `nativeTransfers`. It counts SOL coming **into** the fee wallet from other accounts:
`{ wallet, trades, fees_sol, volume_sol = fees_sol / 0.005, last_trades:[{sig,time,sol}], updated }`.
Results are cached 60 s in memory and with `s-maxage=60`. Warm instances fetch only new signatures. A cold instance re-scans at most 3,000 txs, so all-time totals above that are undercounted until it is made persistent.
Note: anyone can send SOL to the fee wallet, so the counter is "fee-wallet inflows", not proof of trades.

## Vercel notes
- vercel.json has only `functions.maxDuration` and `headers` (CSP etc.). It has no buildCommand or installCommand keys.
- The functions are esbuild-bundled CommonJS with no runtime deps and no BigInt literals.
- The local check `vercel build --yes` passes.

## Not verified live (sandbox had no network)
1. **WebLLM model actually loading** on a real GPU: download progress, cache, and JSON-mode output quality of Qwen2.5-1.5B on our prompt. In the sandbox only the "No WebGPU" fallback path ran.
2. **PumpPortal websocket from the browser**: message shapes (`txType: create/buy/sell/migrate`, `marketCapSol`) come from their docs and are not observed. PumpSwap (post-graduation) trade streams may need a PumpPortal API key now.
3. **PumpPortal trade-local**: CORS from the browser (the `/api/rpc?route=trade-local` fallback exists), the real tx shape (legacy vs v0, which ALTs, which programs, any builder-fee transfer), and whether the inspector's program allowlist covers every `pool:"auto"` route. If a real tx is refused, the Activity log names the program. Add it to `EXTRA_PROGRAMS` after checking it.
4. **Fee-append on real pump txs**: the size headroom under 1232 bytes. The decompile/recompile logic is unit-tested on a pump-shaped fixture with an ALT.
5. **Phantom**: `signAndSendTransaction` with a VersionedTransaction, the fund flow, and the withdraw destination.
6. **Jupiter lite-api v3 / CoinGecko CORS** and response shape.
7. **Helius**: the enhanced transactions API response shape (`nativeTransfers`), and Helius RPC through the proxy.
8. **CSP in production**: whether HF redirect hosts (`*.hf.co`, `*.huggingface.co`) and the Phantom injection all work under the header. If the model download is blocked, check the console for `connect-src` violations.
9. **Wake Lock** and background-tab behaviour: browsers throttle timers in hidden tabs, though websocket events still arrive.
10. The sell fee is 0.5% of the *estimated* SOL out (bonding-curve price × tokens), not the exact fill.
