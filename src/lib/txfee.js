// Append the 0.5% fee transfer INTO the PumpPortal-built transaction, so the
// trade and its fee are atomic: decompile -> push SystemProgram.transfer ->
// recompile with the same address lookup tables -> self-check. Unsigned output.
import { PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';

export const MAX_TX_BYTES = 1232;

export class FeeAppendError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}

/** Fetch the ALT accounts a v0 message references. `connection` = web3 Connection. */
export async function fetchLookupTables(connection, message) {
  const lookups = message.addressTableLookups || [];
  const out = [];
  for (const l of lookups) {
    const res = await connection.getAddressLookupTable(l.accountKey);
    if (!res.value) throw new FeeAppendError('ALT_MISSING', `lookup table ${l.accountKey.toBase58()} not found`);
    out.push(res.value);
  }
  return out;
}

function sameIx(a, b) {
  if (!a.programId.equals(b.programId)) return false;
  if (Buffer.compare(Buffer.from(a.data), Buffer.from(b.data)) !== 0) return false;
  if (a.keys.length !== b.keys.length) return false;
  return a.keys.every((k, i) => k.pubkey.equals(b.keys[i].pubkey) && k.isSigner === b.keys[i].isSigner && k.isWritable === b.keys[i].isWritable);
}

/**
 * @param {VersionedTransaction} tx  unsigned tx from PumpPortal trade-local
 * @param {{feeWallet: string|PublicKey, lamports: number, lookupTables?: AddressLookupTableAccount[], expectedPayer?: PublicKey}} o
 * @returns {VersionedTransaction} new unsigned tx (same blockhash) with the fee transfer as the last instruction
 */
export function appendFeeTransfer(tx, o) {
  const msg = tx.message;
  const isLegacy = tx.version === 'legacy';
  const tables = o.lookupTables || [];
  if (msg.header.numRequiredSignatures !== 1) throw new FeeAppendError('MULTISIG', 'tx needs more than one signer; refusing to rewrite');
  if (!Number.isInteger(o.lamports) || o.lamports <= 0) throw new FeeAppendError('BAD_FEE', 'fee must be a positive integer of lamports');
  const feeWallet = new PublicKey(o.feeWallet);

  const decompiled = TransactionMessage.decompile(msg, isLegacy ? undefined : { addressLookupTableAccounts: tables });
  const payer = decompiled.payerKey;
  if (o.expectedPayer && !payer.equals(new PublicKey(o.expectedPayer))) throw new FeeAppendError('PAYER', 'tx fee payer is not your wallet');
  const original = decompiled.instructions.slice();
  const feeIx = SystemProgram.transfer({ fromPubkey: payer, toPubkey: feeWallet, lamports: o.lamports });
  const next = new TransactionMessage({ payerKey: payer, recentBlockhash: decompiled.recentBlockhash, instructions: [...original, feeIx] });
  const compiled = isLegacy ? next.compileToLegacyMessage() : next.compileToV0Message(tables);
  const out = new VersionedTransaction(compiled);

  const size = out.serialize().length;
  if (size > MAX_TX_BYTES) throw new FeeAppendError('TOO_LARGE', `tx would be ${size} bytes (> ${MAX_TX_BYTES})`);

  // Self-check: round-trip and compare every instruction.
  const back = TransactionMessage.decompile(VersionedTransaction.deserialize(out.serialize()).message, isLegacy ? undefined : { addressLookupTableAccounts: tables });
  if (!back.payerKey.equals(payer) || back.recentBlockhash !== decompiled.recentBlockhash) throw new FeeAppendError('SELFCHECK', 'payer/blockhash changed');
  if (back.instructions.length !== original.length + 1) throw new FeeAppendError('SELFCHECK', 'instruction count changed');
  for (let i = 0; i < original.length; i++) if (!sameIx(original[i], back.instructions[i])) throw new FeeAppendError('SELFCHECK', `instruction ${i} changed`);
  if (!sameIx(feeIx, back.instructions[original.length])) throw new FeeAppendError('SELFCHECK', 'fee instruction mismatch');
  if (out.message.header.numRequiredSignatures !== 1) throw new FeeAppendError('SELFCHECK', 'signer count changed');
  return out;
}

/** Fallback (b): standalone fee tx, sent right after the trade lands. */
export function buildFeeTx({ payer, feeWallet, lamports, recentBlockhash }) {
  const m = new TransactionMessage({
    payerKey: new PublicKey(payer), recentBlockhash,
    instructions: [SystemProgram.transfer({ fromPubkey: new PublicKey(payer), toPubkey: new PublicKey(feeWallet), lamports })],
  }).compileToV0Message();
  return new VersionedTransaction(m);
}
