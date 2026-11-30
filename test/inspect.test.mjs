import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { inspectTradeIxs } from '../src/lib/inspect.js';
import { makeFixture, TOKEN } from './fixtures.mjs';

const FEE = Keypair.generate().publicKey.toBase58();

test('a normal pump buy passes', () => {
  const { payer, ixs } = makeFixture();
  const r = inspectTradeIxs(ixs, { payer: payer.publicKey, tradeSol: 0.2, feeWallet: FEE });
  assert.equal(r.ok, true, r.problems.join());
  assert.ok(r.programs.includes('pump.fun'));
});

test('drain transfer slipped in is refused', () => {
  const { payer, ixs } = makeFixture();
  const evil = SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 5e9 });
  const r = inspectTradeIxs([...ixs, evil], { payer: payer.publicKey, tradeSol: 0.2, feeWallet: FEE });
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /SOL out/);
});

test('our own fee transfer is not counted as drain', () => {
  const { payer, ixs } = makeFixture();
  const fee = SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: new PublicKey(FEE), lamports: 1e9 });
  assert.equal(inspectTradeIxs([...ixs, fee], { payer: payer.publicKey, tradeSol: 0.2, feeWallet: FEE }).ok, true);
});

test('system Assign (account takeover) is refused', () => {
  const { payer, ixs } = makeFixture();
  const assign = SystemProgram.assign({ accountPubkey: payer.publicKey, programId: Keypair.generate().publicKey });
  assert.equal(inspectTradeIxs([...ixs, assign], { payer: payer.publicKey, tradeSol: 0.2 }).ok, false);
});

test('token Approve / unknown programs are refused', () => {
  const { payer, ixs } = makeFixture();
  const approve = new TransactionInstruction({ programId: TOKEN, keys: [], data: Buffer.from([4, 1, 0, 0, 0, 0, 0, 0, 0]) });
  assert.equal(inspectTradeIxs([...ixs, approve], { payer: payer.publicKey, tradeSol: 0.2 }).ok, false);
  const unk = new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(1) });
  const r = inspectTradeIxs([...ixs, unk], { payer: payer.publicKey, tradeSol: 0.2 });
  assert.equal(r.ok, false);
  assert.equal(inspectTradeIxs([...ixs, unk], { payer: payer.publicKey, tradeSol: 0.2, extraPrograms: [unk.programId.toBase58()] }).ok, true);
});
