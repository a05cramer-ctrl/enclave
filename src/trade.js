// Execute one trade: PumpPortal trade-local builds an UNSIGNED tx for our public key
// -> inspect -> append 0.5% fee in the same tx -> sign IN THE TAB (or Phantom) -> send via RPC.
import { PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, Transaction, TransactionInstruction } from '@solana/web3.js';
import { rpc, waitForSig, getTokenBalance, getAllTokenAccounts } from './rpc.js';
import { appendFeeTransfer, fetchLookupTables, buildFeeTx } from './lib/txfee.js';
import { inspectTradeIxs } from './lib/inspect.js';
import { feeLamports, estimateSellSol, priceFromMcapSol } from './lib/fee.js';
import { phantomSignAndSend } from './phantom.js';

const TRADE_LOCAL = 'https://pumpportal.fun/api/trade-local';

async function tradeLocal(body) {
  const opts = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  let r;
  try { r = await fetch(TRADE_LOCAL, opts); }
  catch { r = await fetch('/api/rpc?route=trade-local', opts); } // CORS fallback via our function (public key only)
  if (r.status !== 200) throw new Error(`trade-local ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return new Uint8Array(await r.arrayBuffer());
}

/**
 * @param {object} p
 *  intent {side, mint, amountSol?, percent?, mcapSol?}
 *  mode 'tab'|'phantom', keypair (tab), owner (base58 pubkey), feeWallet, settings {slippagePct, priorityFeeSol}, extraPrograms
 *  log(fn)
 */
export async function executeTrade(p) {
  const { intent, mode, keypair, owner, feeWallet, settings, log } = p;
  const conn = rpc();
  const ownerPk = new PublicKey(owner);

  // Fee base: buy = SOL in; sell = estimated SOL out from the live price.
  let tradeSol = 0, tokenUi = 0;
  if (intent.side === 'buy') tradeSol = intent.amountSol;
  else {
    const bal = await getTokenBalance(owner, intent.mint);
    tokenUi = bal.ui;
    if (!(tokenUi > 0)) throw new Error('nothing to sell (no balance)');
    tradeSol = estimateSellSol(tokenUi, intent.percent, priceFromMcapSol(intent.mcapSol));
  }
  const fee = feeLamports(tradeSol);

  const body = {
    publicKey: owner, action: intent.side, mint: intent.mint,
    amount: intent.side === 'buy' ? intent.amountSol : `${intent.percent}%`,
    denominatedInSol: intent.side === 'buy' ? 'true' : 'false',
    slippage: settings.slippagePct, priorityFee: settings.priorityFeeSol, pool: 'auto',
  };
  const raw = await tradeLocal(body);
  const tx0 = VersionedTransaction.deserialize(raw);
  const tables = tx0.version === 'legacy' ? [] : await fetchLookupTables(conn, tx0.message);

  // Inspect before anything gets signed.
  const ixs = TransactionMessage.decompile(tx0.message, tx0.version === 'legacy' ? undefined : { addressLookupTableAccounts: tables });
  if (!ixs.payerKey.equals(ownerPk)) throw new Error('refused: tx fee payer is not your wallet');
  const chk = inspectTradeIxs(ixs.instructions, { payer: ownerPk, tradeSol: intent.side === 'buy' ? tradeSol : 0, feeWallet, extraPrograms: p.extraPrograms });
  if (!chk.ok) throw new Error(`refused to sign: ${chk.problems.join('; ')}`);

  let tx = tx0, feeMode = 'atomic';
  try { tx = appendFeeTransfer(tx0, { feeWallet, lamports: fee, lookupTables: tables, expectedPayer: ownerPk }); }
  catch (e) { feeMode = 'separate'; log?.(`fee: couldn't fit in the trade tx (${e.code || e.message}); sending it right after`); }

  let sig;
  if (mode === 'phantom') sig = await phantomSignAndSend(tx);
  else {
    tx.sign([keypair]);
    sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3, preflightCommitment: 'confirmed' });
  }
  log?.(`sent ${intent.side} ${intent.symbol ? '$' + intent.symbol : intent.mint.slice(0, 6)} — ${sig}`, sig);
  const conf = await waitForSig(sig);
  if (!conf.ok) throw Object.assign(new Error(`tx failed: ${JSON.stringify(conf.err)}`), { sig });

  let feeSig = null;
  if (feeMode === 'separate') {
    const { blockhash } = await conn.getLatestBlockhash('confirmed');
    const ftx = buildFeeTx({ payer: ownerPk, feeWallet, lamports: fee, recentBlockhash: blockhash });
    if (mode === 'phantom') feeSig = await phantomSignAndSend(ftx);
    else { ftx.sign([keypair]); feeSig = await conn.sendRawTransaction(ftx.serialize()); }
  }
  return { sig, feeLamports: fee, feeMode, feeSig, tradeSol, programs: chk.programs };
}

/** Close empty token accounts (rent back to owner), then sweep all SOL to `dest`. Tab wallet only. */
export async function withdrawAll({ keypair, dest, closeEmpty = true, log }) {
  const conn = rpc();
  const owner = keypair.publicKey;
  if (closeEmpty) {
    const accts = (await getAllTokenAccounts(owner.toBase58())).filter((a) => a.raw === '0');
    for (let i = 0; i < accts.length; i += 10) {
      const chunk = accts.slice(i, i + 10);
      const { blockhash } = await conn.getLatestBlockhash('confirmed');
      const t = new Transaction({ feePayer: owner, recentBlockhash: blockhash });
      for (const a of chunk) t.add(new TransactionInstruction({ programId: a.programId, keys: [{ pubkey: a.pubkey, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: true, isWritable: false }], data: Buffer.from([9]) }));
      t.sign(keypair);
      const s = await conn.sendRawTransaction(t.serialize());
      log?.(`closed ${chunk.length} empty token account(s) — rent back`, s);
      await waitForSig(s);
    }
  }
  const bal = await conn.getBalance(owner, 'confirmed');
  const lamports = bal - 5000; // leave exactly the signature fee → account ends at 0 (rent-safe)
  if (lamports <= 0) throw new Error('nothing to withdraw');
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const t = new Transaction({ feePayer: owner, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: owner, toPubkey: new PublicKey(dest), lamports }));
  t.sign(keypair);
  const sig = await conn.sendRawTransaction(t.serialize());
  log?.(`withdrew ${(lamports / 1e9).toFixed(6)} SOL to ${dest.slice(0, 4)}…${dest.slice(-4)}`, sig);
  return { sig, sol: lamports / 1e9 };
}
