// SOL/USD from Jupiter lite-api price v3, CoinGecko fallback. Both CORS-friendly.
const WSOL = 'So11111111111111111111111111111111111111112';
let last = { usd: 0, at: 0, src: '' };

export async function refreshSolUsd() {
  try {
    const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${WSOL}`);
    const j = await r.json();
    const p = Number(j?.[WSOL]?.usdPrice);
    if (p > 0) return (last = { usd: p, at: Date.now(), src: 'Jupiter' });
  } catch {}
  try {
    const r = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd');
    const j = await r.json();
    const p = Number(j?.solana?.usd);
    if (p > 0) return (last = { usd: p, at: Date.now(), src: 'CoinGecko' });
  } catch {}
  return last;
}
export const solUsd = () => last.usd;
export const priceInfo = () => last;
