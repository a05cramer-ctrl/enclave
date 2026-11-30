// Fixture: a v0 transaction shaped like a PumpPortal pump.fun buy
// (compute budget x2, ATA create-idempotent, pump buy with many accounts, half of them via an ALT).
import {
  Keypair, PublicKey, ComputeBudgetProgram, TransactionInstruction, TransactionMessage,
  VersionedTransaction, AddressLookupTableAccount, SystemProgram,
} from '@solana/web3.js';
import { createVerify, verify as edVerify } from 'node:crypto';

export const PUMP = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
export const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const BLOCKHASH = 'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi';

const seeded = (i) => Keypair.fromSeed(new Uint8Array(32).fill(i)).publicKey;

export function makeFixture({ payer = Keypair.fromSeed(new Uint8Array(32).fill(7)), extraIxs = [], altSize = 16, legacy = false } = {}) {
  const altAddrs = Array.from({ length: altSize }, (_, i) => seeded(40 + i));
  altAddrs[0] = SystemProgram.programId; altAddrs[1] = TOKEN; // common programs often sit in pump ALTs
  const alt = new AddressLookupTableAccount({
    key: seeded(99),
    state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 1, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: altAddrs },
  });
  const mint = seeded(3), curve = seeded(4), curveAta = seeded(5), userAta = seeded(6);
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 250_000 }),
    new TransactionInstruction({
      programId: ATA, data: Buffer.from([1]),
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true }, { pubkey: userAta, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN, isSigner: false, isWritable: false },
      ],
    }),
    new TransactionInstruction({
      programId: PUMP,
      data: Buffer.concat([Buffer.from([102, 6, 61, 18, 1, 218, 235, 234]), Buffer.alloc(16, 1)]),
      keys: [
        ...altAddrs.slice(2, 10).map((pubkey, i) => ({ pubkey, isSigner: false, isWritable: i % 2 === 0 })),
        { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: curve, isSigner: false, isWritable: true },
        { pubkey: curveAta, isSigner: false, isWritable: true }, { pubkey: userAta, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN, isSigner: false, isWritable: false },
      ],
    }),
    ...extraIxs,
  ];
  const tm = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: BLOCKHASH, instructions: ixs });
  const msg = legacy ? tm.compileToLegacyMessage() : tm.compileToV0Message([alt]);
  const tx = new VersionedTransaction(msg);
  // What PumpPortal returns: serialized unsigned tx bytes.
  return { payer, alt, bytes: tx.serialize(), ixs };
}

export function verifyEd25519(pubkey, message, signature) {
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pubkey.toBytes())]);
  return edVerify(null, Buffer.from(message), { key: spki, format: 'der', type: 'spki' }, Buffer.from(signature));
}
