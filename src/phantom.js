// Phantom: fund the tab wallet, receive withdrawals, and "Phantom mode" signing.
import { PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { rpc } from './rpc.js';

export function provider() {
  const p = window.phantom?.solana || (window.solana?.isPhantom ? window.solana : null);
  return p?.isPhantom ? p : null;
}

export async function connectPhantom() {
  const p = provider();
  if (!p) throw new Error('Phantom not found — install it or open this page in the Phantom app browser');
  const r = await p.connect();
  return (r?.publicKey || p.publicKey).toBase58();
}

/** Fund the tab wallet from Phantom: a plain SystemProgram transfer the user signs in Phantom. */
export async function fundFromPhantom(toPubkey, sol) {
  const p = provider(); if (!p?.publicKey) throw new Error('connect Phantom first');
  const lamports = Math.round(sol * 1e9);
  const { blockhash } = await rpc().getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: p.publicKey, recentBlockhash: blockhash })
    .add(SystemProgram.transfer({ fromPubkey: p.publicKey, toPubkey: new PublicKey(toPubkey), lamports }));
  const { signature } = await p.signAndSendTransaction(tx);
  return signature;
}

/** Phantom mode: Phantom signs (and sends) each trade. */
export async function phantomSignAndSend(vtx) {
  const p = provider(); if (!p?.publicKey) throw new Error('connect Phantom first');
  const { signature } = await p.signAndSendTransaction(vtx);
  return signature;
}
