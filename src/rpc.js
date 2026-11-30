// RPC selection: our /api/rpc proxy (Helius, allowlisted) if configured, else a public endpoint.
import { Connection, PublicKey } from '@solana/web3.js';

let conn = null, endpointLabel = '';

export async function initRpc(cfg) {
  let url = cfg.RPC_FALLBACK || 'https://api.mainnet-beta.solana.com';
  endpointLabel = new URL(url).host;
  try {
    const r = await fetch('/api/rpc', { method: 'GET' });
    if (r.ok) { const j = await r.json(); if (j.configured) { url = `${location.origin}/api/rpc`; endpointLabel = `${location.host}/api/rpc → Helius`; } }
  } catch {}
  conn = new Connection(url, { commitment: 'confirmed', fetch: (...a) => window.fetch(...a), disableRetryOnRateLimit: false });
  return conn;
}
export const rpc = () => conn;
export const rpcLabel = () => endpointLabel;

export async function getSolBalance(pubkey) {
  return (await conn.getBalance(new PublicKey(pubkey), 'confirmed')) / 1e9;
}

/** Token balance (UI units) for a mint, either token program. */
export async function getTokenBalance(owner, mint) {
  const res = await conn.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) }, 'confirmed');
  let ui = 0, raw = BigInt(0), decimals = 6;
  for (const a of res.value) {
    const t = a.account.data.parsed.info.tokenAmount;
    ui += Number(t.uiAmount || 0); raw += BigInt(t.amount); decimals = t.decimals;
  }
  return { ui, raw, decimals, accounts: res.value };
}

/** All token accounts (both programs) for the holdings list / withdraw. */
export async function getAllTokenAccounts(owner) {
  const progs = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
  const out = [];
  for (const p of progs) {
    const res = await conn.getParsedTokenAccountsByOwner(new PublicKey(owner), { programId: new PublicKey(p) }, 'confirmed');
    for (const a of res.value) {
      const info = a.account.data.parsed.info;
      out.push({ pubkey: a.pubkey, programId: new PublicKey(p), mint: info.mint, ui: Number(info.tokenAmount.uiAmount || 0), raw: info.tokenAmount.amount, lamports: a.account.lamports });
    }
  }
  return out;
}

/** Poll signature status (no websocket needed). */
export async function waitForSig(sig, timeoutMs = 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await conn.getSignatureStatuses([sig]);
    const s = r.value[0];
    if (s?.err) return { ok: false, err: s.err };
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return { ok: true };
    await new Promise((res) => setTimeout(res, 1500));
  }
  return { ok: false, err: 'timeout (may still land — check Solscan)' };
}
