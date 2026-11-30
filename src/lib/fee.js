// Fee math. Integer lamports everywhere. 0.5% of the trade's SOL value, min 0.0001 SOL.
export const LAMPORTS_PER_SOL = 1_000_000_000;
export const FEE_BPS = 50; // 0.5%
export const MIN_FEE_LAMPORTS = 100_000; // 0.0001 SOL

export function solToLamports(sol) {
  if (typeof sol !== 'number' || !Number.isFinite(sol) || sol < 0) throw new Error('bad SOL amount');
  return Math.round(sol * LAMPORTS_PER_SOL);
}

/** Fee in lamports for a trade worth `sol` SOL (buy size, or estimated SOL out on a sell). */
export function feeLamports(sol) {
  const l = solToLamports(sol);
  return Math.max(Math.round((l * FEE_BPS) / 10_000), MIN_FEE_LAMPORTS);
}

/** Volume implied by fees received (what /api/stats reports). */
export function volumeFromFees(feesSol) {
  return feesSol / (FEE_BPS / 10_000);
}

/** Estimated SOL out for selling `percent` of `tokenUi` tokens at `priceSol` per token (pump.fun supply = 1e9). */
export function estimateSellSol(tokenUi, percent, priceSol) {
  if (!(tokenUi > 0) || !(percent > 0) || !(priceSol > 0)) return 0;
  return tokenUi * (percent / 100) * priceSol;
}

/** Price per token in SOL from a PumpPortal event's marketCapSol (1B supply on pump.fun). */
export function priceFromMcapSol(marketCapSol) {
  return marketCapSol > 0 ? marketCapSol / 1e9 : 0;
}
