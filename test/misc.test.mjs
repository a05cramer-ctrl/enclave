import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { feeLamports, volumeFromFees, estimateSellSol, priceFromMcapSol, MIN_FEE_LAMPORTS } from '../src/lib/fee.js';
import { checkIntent, clampMaxSol } from '../src/lib/guard.js';
import { encryptSecret, decryptSecret, createTabWallet, unlockTabWallet, exportSecretB58, loadVaultRecord } from '../src/lib/vault.js';
import { Engine } from '../src/lib/engine.js';
import { validateRule } from '../src/lib/rule.js';
import bs58 from 'bs58';

test('fee math: exactly 0.5%, min 0.0001 SOL, integer lamports', () => {
  assert.equal(feeLamports(1), 5_000_000);
  assert.equal(feeLamports(0.2), 1_000_000);
  assert.equal(feeLamports(0.01), MIN_FEE_LAMPORTS); // 0.00005 < min
  assert.equal(feeLamports(0.02), 100_000);
  assert.equal(feeLamports(0.123456789), 617_284);
  assert.ok(Number.isInteger(feeLamports(0.333333)));
  assert.equal(volumeFromFees(0.5), 100);
  assert.equal(priceFromMcapSol(30), 3e-8);
  assert.ok(Math.abs(estimateSellSol(1e7, 50, 3e-8) - 0.15) < 1e-12);
  assert.throws(() => feeLamports(-1));
});

test('guard: stop, fee wallet, hourly cap, size cap + balance reserve', () => {
  const base = { stopped: false, feeWallet: 'x', maxSolPerTrade: 1, maxTradesPerHour: 2, balanceSol: 0.5, reserveSol: 0.01, tradeTimes: [], now: 10_000_000 };
  assert.equal(checkIntent({ side: 'buy', amountSol: 0.1 }, { ...base, stopped: true }).ok, false);
  assert.equal(checkIntent({ side: 'buy', amountSol: 0.1 }, { ...base, feeWallet: '' }).ok, false);
  assert.equal(checkIntent({ side: 'buy', amountSol: 0.1 }, { ...base, tradeTimes: [base.now - 1000, base.now - 2000] }).ok, false);
  assert.equal(checkIntent({ side: 'buy', amountSol: 0.1 }, { ...base, tradeTimes: [base.now - 4_000_000, base.now - 2000] }).ok, true, 'old trades fall out of the hour');
  assert.equal(checkIntent({ side: 'sell', percent: 100, exit: true }, { ...base, tradeTimes: [base.now - 1, base.now - 2] }).ok, true, 'exits bypass hourly cap');
  const r = checkIntent({ side: 'buy', amountSol: 5 }, base);
  assert.equal(r.ok, true); assert.ok(r.amountSol <= 0.49 / 1.005 + 1e-9); assert.equal(r.clamped, true);
  assert.equal(checkIntent({ side: 'buy', amountSol: 0.1 }, { ...base, balanceSol: 0.005 }).ok, false);
  assert.equal(clampMaxSol(10, 2), 2);
  assert.equal(clampMaxSol('abc', 2), 1);
});

test('vault: AES-GCM/PBKDF2 roundtrip via IndexedDB, wrong pass fails, export matches', async () => {
  const secret = crypto.getRandomValues(new Uint8Array(64));
  const rec = await encryptSecret(secret, 'correct horse', 1000);
  assert.deepEqual(await decryptSecret(rec, 'correct horse'), secret);
  await assert.rejects(decryptSecret(rec, 'wrong horse!'), /wrong passphrase/);
  await assert.rejects(encryptSecret(secret, 'short'), /8 characters/);

  const kp = await createTabWallet('hunter2hunter2'); // default 600k iterations
  const stored = await loadVaultRecord();
  assert.equal(stored.pubkey, kp.publicKey.toBase58());
  assert.equal(stored.iterations, 600_000);
  assert.ok(!JSON.stringify(stored).includes(bs58.encode(kp.secretKey)), 'secret not stored in clear');
  const kp2 = await unlockTabWallet('hunter2hunter2');
  assert.deepEqual(kp2.secretKey, kp.secretKey);
  await assert.rejects(unlockTabWallet('nope-nope-nope'));
  assert.equal(await exportSecretB58('hunter2hunter2'), bs58.encode(kp.secretKey));
});

function mkEngine() {
  let t = 1_000_000; const intents = [];
  const e = new Engine({ now: () => t, solUsd: () => 200, emit: (i) => intents.push(i) });
  return { e, intents, adv: (ms) => (t += ms) };
}
const rule = (o) => validateRule(o).rule;

test('engine: new_coin static filters fire once per mint, respect max_trades', () => {
  const { e, intents } = mkEngine();
  e.setRules([{ id: 'A', armed: true, rule: rule({ trigger: 'new_coin', filters: { name_contains: 'cat', dev_buy_max_sol: 1 }, action: { side: 'buy', amount_sol: 0.1 }, max_trades: 2 }) }]);
  e.onNewToken({ txType: 'create', mint: 'm1', name: 'Dog', symbol: 'DOG', solAmount: 0.5, marketCapSol: 30 });
  e.onNewToken({ txType: 'create', mint: 'm2', name: 'Big Cat', symbol: 'BCAT', solAmount: 3, marketCapSol: 30 });
  e.onNewToken({ txType: 'create', mint: 'm3', name: 'catwif', symbol: 'CW', solAmount: 0.5, marketCapSol: 30 });
  e.onNewToken({ txType: 'create', mint: 'm4', name: 'CATS', symbol: 'C', solAmount: 0, marketCapSol: 30 });
  e.onNewToken({ txType: 'create', mint: 'm5', name: 'cat5', symbol: 'C5', solAmount: 0, marketCapSol: 30 });
  assert.deepEqual(intents.map((i) => i.mint), ['m3', 'm4']);
  assert.equal(intents[0].amountSol, 0.1);
});

test('engine: min buys in first minute watches then fires / expires', () => {
  const { e, intents, adv } = mkEngine();
  e.setRules([{ id: 'B', armed: true, rule: rule({ trigger: 'new_coin', filters: { min_buys_in_first_min: 3 }, action: { side: 'buy', amount_sol: 0.1 } }) }]);
  e.onNewToken({ txType: 'create', mint: 'x', symbol: 'X', solAmount: 0, marketCapSol: 30 });
  e.onNewToken({ txType: 'create', mint: 'y', symbol: 'Y', solAmount: 0, marketCapSol: 30 });
  assert.deepEqual([...e.wantedMints()].sort(), ['x', 'y']);
  for (let i = 0; i < 3; i++) { adv(5000); e.onTrade({ mint: 'x', txType: 'buy', marketCapSol: 32 }); }
  assert.deepEqual(intents.map((i) => i.mint), ['x']);
  adv(61_000); e.onTrade({ mint: 'y', txType: 'buy', marketCapSol: 31 });
  e.tick();
  assert.equal(e.candidates.size, 0);
  assert.equal(intents.length, 1);
});

test('engine: positions exit on TP, SL and max hold', () => {
  const { e, intents, adv } = mkEngine();
  e.openPosition({ mint: 'p1', ruleId: 'A', mcapSol: 100, exits: { take_profit_x: 2 } });
  e.openPosition({ mint: 'p2', ruleId: 'A', mcapSol: 100, exits: { stop_loss_pct: 30 } });
  e.openPosition({ mint: 'p3', ruleId: 'A', mcapSol: 100, exits: { max_hold_min: 1 } });
  e.onTrade({ mint: 'p1', txType: 'buy', marketCapSol: 150 });
  e.onTrade({ mint: 'p2', txType: 'sell', marketCapSol: 80 });
  assert.equal(intents.length, 0);
  e.onTrade({ mint: 'p1', txType: 'buy', marketCapSol: 205 });
  e.onTrade({ mint: 'p2', txType: 'sell', marketCapSol: 69 });
  e.onTrade({ mint: 'p2', txType: 'sell', marketCapSol: 60 }); // no double exit while closing
  adv(61_000); e.tick();
  assert.deepEqual(intents.map((i) => [i.mint, i.side, i.percent, i.exit]), [['p1', 'sell', 100, true], ['p2', 'sell', 100, true], ['p3', 'sell', 100, true]]);
  e.exitFailed('p2'); e.onTrade({ mint: 'p2', txType: 'sell', marketCapSol: 60 });
  assert.equal(intents.length, 3, 'retry is delayed');
  adv(16_000); e.onTrade({ mint: 'p2', txType: 'sell', marketCapSol: 60 });
  assert.equal(intents.length, 4);
});

test('engine: coin_ca mcap + hold-above timing; release() frees the slot', () => {
  const CA = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr';
  const { e, intents, adv } = mkEngine();
  e.setRules([{ id: 'C', armed: true, rule: rule({ trigger: 'coin_ca', ca: CA, filters: { min_mcap_usd: 50_000, hold_above_usd_for_sec: 30 }, action: { side: 'buy', amount_sol: 0.3 } }) }]);
  assert.ok(e.wantedMints().has(CA));
  e.onTrade({ mint: CA, txType: 'buy', marketCapSol: 260 }); // $52k
  adv(20_000); e.onTrade({ mint: CA, txType: 'buy', marketCapSol: 260 });
  assert.equal(intents.length, 0);
  adv(11_000); e.onTrade({ mint: CA, txType: 'buy', marketCapSol: 261 });
  assert.equal(intents.length, 1);
  assert.equal(e.wantedMints().has(CA), false, 'max_trades reached → unsubscribe');
  e.release('C', CA);
  assert.equal(e.wantedMints().has(CA), true);
});

test('engine: graduation uses meta from earlier create event for name filter', () => {
  const { e, intents } = mkEngine();
  e.setRules([{ id: 'G', armed: true, rule: rule({ trigger: 'graduation', filters: { ticker_contains: 'pep' }, action: { side: 'buy', amount_sol: 0.2 } }) }]);
  e.onNewToken({ txType: 'create', mint: 'g1', name: 'Pepe Two', symbol: 'PEP2', solAmount: 0, marketCapSol: 30 });
  e.onMigration({ txType: 'migrate', mint: 'g1' });
  e.onMigration({ txType: 'migrate', mint: 'g2' });
  assert.deepEqual(intents.map((i) => i.mint), ['g1']);
});
