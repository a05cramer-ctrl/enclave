// Pure aggregation of fee-wallet inflows into public stats. Input: Helius enhanced
// transactions (GET /v0/addresses/{addr}/transactions) — each has nativeTransfers[].
export const FEE_RATE = 0.005;

export function feeInflows(txs, feeWallet) {
  const out = [];
  for (const t of txs || []) {
    if (t.transactionError) continue;
    let lamports = 0;
    for (const n of t.nativeTransfers || []) if (n.toUserAccount === feeWallet && n.fromUserAccount !== feeWallet) lamports += n.amount || 0;
    if (lamports > 0) out.push({ sig: t.signature, time: t.timestamp, sol: lamports / 1e9 });
  }
  return out;
}

export function aggregate(inflows) {
  const fees = inflows.reduce((a, b) => a + b.sol, 0);
  const sorted = [...inflows].sort((a, b) => b.time - a.time);
  return {
    trades: inflows.length,
    fees_sol: +fees.toFixed(9),
    volume_sol: +(fees / FEE_RATE).toFixed(6),
    last_trades: sorted.slice(0, 20),
  };
}

export function parseFeeWalletFromConfig(js) {
  const m = String(js).match(/FEE_WALLET\s*:\s*["'`]([1-9A-HJ-NP-Za-km-z]{32,44})["'`]/);
  return m ? m[1] : null;
}
