// Hard caps enforced in code, independent of whatever the model parsed.
export const DEFAULTS = { maxSolPerTrade: 1, maxTradesPerHour: 10, reserveSol: 0.01, slippagePct: 15, priorityFeeSol: 0.0005 };

/**
 * @returns {{ok:boolean, reason?:string, amountSol?:number}}
 * ctx: { stopped, maxSolPerTrade, maxTradesPerHour, balanceSol, reserveSol, tradeTimes:number[], now, feeWallet }
 */
export function checkIntent(intent, ctx) {
  if (ctx.stopped) return { ok: false, reason: 'STOP is on' };
  if (!ctx.feeWallet) return { ok: false, reason: 'FEE_WALLET not set in config.js' };
  const hourAgo = ctx.now - 3_600_000;
  const recent = (ctx.tradeTimes || []).filter((t) => t > hourAgo).length;
  if (!intent.exit && recent >= ctx.maxTradesPerHour) return { ok: false, reason: `hourly cap (${ctx.maxTradesPerHour}/h) reached` };
  if (intent.side === 'buy') {
    const cap = Math.min(ctx.maxSolPerTrade, Math.max(0, (ctx.balanceSol ?? 0) - (ctx.reserveSol ?? DEFAULTS.reserveSol)));
    if (!(intent.amountSol > 0)) return { ok: false, reason: 'no buy amount' };
    if (cap <= 0) return { ok: false, reason: 'balance too low (keep ~0.01 SOL for fees/rent)' };
    // Fee (0.5%) comes on top of the buy, so leave room for it.
    const amountSol = Math.min(intent.amountSol, cap / 1.005);
    return { ok: true, amountSol: Math.floor(amountSol * 1e6) / 1e6, clamped: amountSol < intent.amountSol };
  }
  if (intent.side === 'sell') {
    if (!(intent.percent > 0 && intent.percent <= 100)) return { ok: false, reason: 'bad sell percent' };
    return { ok: true };
  }
  return { ok: false, reason: 'unknown side' };
}

/** User-adjustable cap: never above the wallet balance, never below 0.001. */
export function clampMaxSol(v, balanceSol) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULTS.maxSolPerTrade;
  const upper = balanceSol > 0 ? Math.max(balanceSol, 0.001) : n;
  return Math.max(0.001, Math.min(n, upper));
}
