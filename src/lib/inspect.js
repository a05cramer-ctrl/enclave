// Transaction inspector: the tab signs automatically, so it refuses to sign
// anything that doesn't look like a trade. Guards against a compromised or
// malicious tx-builder API (e.g. one that slips in a "transfer everything").
import { PublicKey, SystemProgram } from '@solana/web3.js';

export const KNOWN_PROGRAMS = {
  ComputeBudget111111111111111111111111111111: 'Compute budget',
  '11111111111111111111111111111111': 'System',
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: 'Associated token',
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: 'SPL Token',
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: 'Token-2022',
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': 'pump.fun',
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: 'PumpSwap',
  pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ: 'pump fees',
  LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj: 'Raydium LaunchLab',
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: 'Raydium CPMM',
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium AMM v4',
  dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN: 'Meteora DBC',
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: 'Meteora DAMM v2',
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: 'Memo',
};
const SYSTEM = SystemProgram.programId.toBase58();
const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

/**
 * @param {TransactionInstruction[]} ixs  decompiled instructions
 * @param {{payer: PublicKey, tradeSol: number, feeWallet?: string, extraPrograms?: string[]}} o
 * @returns {{ok:boolean, problems:string[], programs:string[], topLevelSolOut:number}}
 */
export function inspectTradeIxs(ixs, o) {
  const problems = [], programs = [];
  const payer = new PublicKey(o.payer).toBase58();
  const extra = new Set(o.extraPrograms || []);
  let solOut = 0;
  for (const ix of ixs) {
    const pid = ix.programId.toBase58();
    programs.push(KNOWN_PROGRAMS[pid] || pid);
    if (!KNOWN_PROGRAMS[pid] && !extra.has(pid)) { problems.push(`unknown program ${pid}`); continue; }
    const data = Buffer.from(ix.data);
    if (pid === SYSTEM) {
      const kind = data.length >= 4 ? data.readUInt32LE(0) : -1;
      if (kind === 2) { // Transfer
        const from = ix.keys[0]?.pubkey.toBase58();
        const to = ix.keys[1]?.pubkey.toBase58();
        const lamports = Number(data.readBigUInt64LE(4));
        if (from === payer && to !== o.feeWallet) solOut += lamports;
      } else problems.push(`system instruction #${kind} not allowed (only transfers)`);
    } else if (TOKEN_PROGRAMS.has(pid)) {
      const kind = data[0];
      if (kind === 9) { // CloseAccount: rent must come back to payer
        if (ix.keys[1]?.pubkey.toBase58() !== payer) problems.push('token close sends rent to someone else');
      } else if (kind !== 17) problems.push(`token instruction #${kind} not allowed`); // 17 = SyncNative
    } else if (pid === ATA) {
      if (ix.keys[0]?.pubkey.toBase58() !== payer) problems.push('ATA payer is not your wallet');
    }
  }
  // Top-level SOL out (wraps for WSOL routes, tips, builder fees) must stay small vs the trade.
  const tradeLamports = Math.round((o.tradeSol || 0) * 1e9);
  const limit = tradeLamports * 1.02 + 10_000_000; // trade size (+2%) when routed via WSOL wrap, + 0.01 SOL for tips/fees
  if (solOut > limit) problems.push(`moves ${(solOut / 1e9).toFixed(4)} SOL out at top level (limit ${(limit / 1e9).toFixed(4)})`);
  return { ok: problems.length === 0, problems, programs, topLevelSolOut: solOut };
}
