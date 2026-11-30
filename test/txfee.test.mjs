import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, TransactionInstruction } from '@solana/web3.js';
import { appendFeeTransfer, buildFeeTx, FeeAppendError, MAX_TX_BYTES } from '../src/lib/txfee.js';
import { feeLamports } from '../src/lib/fee.js';
import { makeFixture, verifyEd25519, BLOCKHASH } from './fixtures.mjs';

const FEE_WALLET = Keypair.fromSeed(new Uint8Array(32).fill(200)).publicKey;

test('v0: decompile → append fee → recompile with same ALT keeps every instruction', () => {
  const { payer, alt, bytes, ixs } = makeFixture();
  const tx0 = VersionedTransaction.deserialize(bytes);
  assert.equal(tx0.version, 0);
  assert.equal(tx0.message.addressTableLookups.length, 1);
  const fee = feeLamports(0.2);
  assert.equal(fee, 1_000_000);

  const out = appendFeeTransfer(tx0, { feeWallet: FEE_WALLET, lamports: fee, lookupTables: [alt], expectedPayer: payer.publicKey });
  const rt = VersionedTransaction.deserialize(out.serialize());
  assert.equal(rt.version, 0);
  assert.equal(rt.message.recentBlockhash, BLOCKHASH);
  assert.ok(rt.message.staticAccountKeys[0].equals(payer.publicKey));
  assert.equal(rt.message.header.numRequiredSignatures, 1);
  assert.ok(rt.message.addressTableLookups.length >= 1, 'still uses the lookup table');
  assert.ok(out.serialize().length <= MAX_TX_BYTES);

  const back = TransactionMessage.decompile(rt.message, { addressLookupTableAccounts: [alt] });
  // Account flags are message-level in Solana, so compare against the ORIGINAL tx as decompiled (what the chain would execute).
  const orig = TransactionMessage.decompile(tx0.message, { addressLookupTableAccounts: [alt] }).instructions;
  assert.equal(orig.length, ixs.length);
  assert.equal(back.instructions.length, ixs.length + 1);
  for (let i = 0; i < ixs.length; i++) {
    assert.ok(back.instructions[i].programId.equals(ixs[i].programId));
    assert.deepEqual(Buffer.from(back.instructions[i].data), Buffer.from(ixs[i].data));
    assert.deepEqual(back.instructions[i].keys.map((k) => k.pubkey.toBase58()), ixs[i].keys.map((k) => k.pubkey.toBase58()));
    assert.deepEqual(back.instructions[i].keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), orig[i].keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
  }
  const feeIx = back.instructions.at(-1);
  assert.ok(feeIx.programId.equals(SystemProgram.programId));
  assert.ok(feeIx.keys[0].pubkey.equals(payer.publicKey));
  assert.ok(feeIx.keys[1].pubkey.equals(FEE_WALLET));
  assert.equal(Number(Buffer.from(feeIx.data).readBigUInt64LE(4)), fee);

  // sign locally and verify the signature against the message bytes
  out.sign([payer]);
  assert.ok(verifyEd25519(payer.publicKey, out.message.serialize(), out.signatures[0]));
});

test('legacy message path works too', () => {
  const { payer, bytes, ixs } = makeFixture({ legacy: true });
  const tx0 = VersionedTransaction.deserialize(bytes);
  assert.equal(tx0.version, 'legacy');
  const out = appendFeeTransfer(tx0, { feeWallet: FEE_WALLET, lamports: 100_000 });
  const back = TransactionMessage.decompile(VersionedTransaction.deserialize(out.serialize()).message);
  assert.equal(back.instructions.length, ixs.length + 1);
});

test('refuses txs that need another signer', () => {
  const other = Keypair.generate();
  const { bytes, alt } = makeFixture({ extraIxs: [new TransactionInstruction({ programId: SystemProgram.programId, keys: [{ pubkey: other.publicKey, isSigner: true, isWritable: true }], data: Buffer.alloc(0) })] });
  const tx0 = VersionedTransaction.deserialize(bytes);
  assert.throws(() => appendFeeTransfer(tx0, { feeWallet: FEE_WALLET, lamports: 100_000, lookupTables: [alt] }), (e) => e instanceof FeeAppendError && e.code === 'MULTISIG');
});

test('refuses when payer is not the expected wallet', () => {
  const { bytes, alt } = makeFixture();
  assert.throws(() => appendFeeTransfer(VersionedTransaction.deserialize(bytes), { feeWallet: FEE_WALLET, lamports: 100_000, lookupTables: [alt], expectedPayer: Keypair.generate().publicKey }), (e) => e.code === 'PAYER');
});

test('TOO_LARGE when the fee does not fit → caller falls back to separate fee tx', () => {
  // pad with a memo-like ix with big data so the base tx is just under the limit
  const pad = (n) => new TransactionInstruction({ programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'), keys: [], data: Buffer.alloc(n, 0x61) });
  let size = 0, n = 700, fx;
  for (; n < 1100; n += 1) { fx = makeFixture({ extraIxs: [pad(n)] }); size = fx.bytes.length; if (size >= MAX_TX_BYTES - 20) break; }
  assert.ok(size <= MAX_TX_BYTES);
  assert.throws(() => appendFeeTransfer(VersionedTransaction.deserialize(fx.bytes), { feeWallet: FEE_WALLET, lamports: 100_000, lookupTables: [fx.alt] }), (e) => e.code === 'TOO_LARGE');
  const ftx = buildFeeTx({ payer: fx.payer.publicKey, feeWallet: FEE_WALLET, lamports: 100_000, recentBlockhash: BLOCKHASH });
  ftx.sign([fx.payer]);
  assert.ok(verifyEd25519(fx.payer.publicKey, ftx.message.serialize(), ftx.signatures[0]));
});

test('rejects non-integer / zero fee', () => {
  const { bytes, alt } = makeFixture();
  assert.throws(() => appendFeeTransfer(VersionedTransaction.deserialize(bytes), { feeWallet: FEE_WALLET, lamports: 0.5, lookupTables: [alt] }), (e) => e.code === 'BAD_FEE');
});
