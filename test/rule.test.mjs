import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRule, fallbackParse, ruleChips, extractJson, isValidMint, RULE_JSON_SCHEMA } from '../src/lib/rule.js';

const CA = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr';

test('valid new_coin buy normalizes, default max_trades', () => {
  const v = validateRule({ trigger: 'new_coin', filters: { name_contains: ' cat ', dev_buy_max_sol: '1' }, action: { side: 'buy', amount_sol: 0.2 }, exits: { take_profit_x: 2, stop_loss_pct: 30 } });
  assert.equal(v.ok, true, v.errors.join());
  assert.deepEqual(v.rule, { trigger: 'new_coin', filters: { name_contains: 'cat', dev_buy_max_sol: 1 }, action: { side: 'buy', amount_sol: 0.2 }, exits: { take_profit_x: 2, stop_loss_pct: 30 }, max_trades: 3 });
});

test('hard cap clamps buy size regardless of the model', () => {
  const v = validateRule({ trigger: 'graduation', filters: {}, action: { side: 'buy', amount_sol: 50 } }, { maxSolPerTrade: 1 });
  assert.equal(v.ok, true);
  assert.equal(v.rule.action.amount_sol, 1);
  assert.match(v.warnings.join(), /clamped/);
});

test('rejects bad inputs', () => {
  assert.equal(validateRule(null).ok, false);
  assert.equal(validateRule({ trigger: 'moon', filters: {}, action: { side: 'buy', amount_sol: 1 } }).ok, false);
  assert.equal(validateRule({ trigger: 'new_coin', filters: {}, action: { side: 'buy' } }).ok, false);
  assert.equal(validateRule({ trigger: 'coin_ca', filters: {}, action: { side: 'buy', amount_sol: 0.1 } }).ok, false, 'coin_ca needs ca');
  assert.equal(validateRule({ trigger: 'coin_ca', ca: 'notavalidaddress', filters: {}, action: { side: 'buy', amount_sol: 0.1 } }).ok, false);
  assert.equal(validateRule({ trigger: 'new_coin', filters: {}, action: { side: 'sell', percent: 50 } }).ok, false, 'sell needs a coin');
  assert.equal(validateRule({ trigger: 'new_coin', filters: { min_mcap_usd: 9, max_mcap_usd: 1 }, action: { side: 'buy', amount_sol: 1 } }).ok, false);
  assert.equal(validateRule({ trigger: 'new_coin', filters: {}, action: { side: 'buy', amount_sol: 1 }, exits: { take_profit_x: 0.5 } }).ok, false);
  assert.equal(validateRule({ trigger: 'new_coin', filters: { hold_above_usd_for_sec: 30 }, action: { side: 'buy', amount_sol: 1 } }).ok, false, 'hold needs min mcap');
});

test('sell defaults to 100%, coin_ca max_trades defaults to 1, mcap strings coerce', () => {
  const v = validateRule({ trigger: 'coin_ca', ca: CA, filters: { min_mcap_usd: '1m' }, action: { side: 'sell' } });
  assert.equal(v.ok, true, v.errors.join());
  assert.equal(v.rule.action.percent, 100);
  assert.equal(v.rule.max_trades, 1);
  assert.equal(v.rule.filters.min_mcap_usd, 1_000_000);
});

test('unknown keys dropped with warning', () => {
  const v = validateRule({ trigger: 'new_coin', filters: { foo: 1 }, action: { side: 'buy', amount_sol: 0.1 }, evil: 'x' });
  assert.equal(v.ok, true);
  assert.equal(v.rule.evil, undefined);
  assert.equal(v.warnings.length, 2);
});

test('extractJson handles fences and think blocks', () => {
  assert.deepEqual(extractJson('<think>{"no":1}</think>```json\n{"a":{"b":"}"}}\n```'), { a: { b: '}' } });
  assert.equal(extractJson('nothing'), null);
});

test('fallback parser: main examples', () => {
  const a = validateRule(fallbackParse('buy 0.1 sol of every new coin with cat in the name, dev buy under 1 sol, take profit 2x, stop loss 30%'));
  assert.equal(a.ok, true, a.errors.join());
  assert.equal(a.rule.trigger, 'new_coin');
  assert.equal(a.rule.filters.name_contains, 'cat');
  assert.equal(a.rule.filters.dev_buy_max_sol, 1);
  assert.equal(a.rule.action.amount_sol, 0.1);
  assert.deepEqual(a.rule.exits, { take_profit_x: 2, stop_loss_pct: 30 });

  const b = validateRule(fallbackParse('when a coin graduates above 80k buy 0.25 sol, sell after 20 minutes, max 3 trades'));
  assert.equal(b.ok, true, b.errors.join());
  assert.equal(b.rule.trigger, 'graduation');
  assert.equal(b.rule.filters.min_mcap_usd, 80000);
  assert.equal(b.rule.action.amount_sol, 0.25);
  assert.equal(b.rule.exits.max_hold_min, 20);
  assert.equal(b.rule.max_trades, 3);

  const c = validateRule(fallbackParse('buy 0.2 sol of new coins with 15 buys in the first minute, tp 3x, sl 40%'));
  assert.equal(c.ok, true, c.errors.join());
  assert.equal(c.rule.filters.min_buys_in_first_min, 15);
  assert.equal(c.rule.exits.take_profit_x, 3);
  assert.equal(c.rule.exits.stop_loss_pct, 40);

  const d = validateRule(fallbackParse(`sell 50% of ${CA} when mcap hits 1m`));
  assert.equal(d.ok, true, d.errors.join());
  assert.equal(d.rule.trigger, 'coin_ca');
  assert.equal(d.rule.action.side, 'sell');
  assert.equal(d.rule.action.percent, 50);
  assert.equal(d.rule.filters.min_mcap_usd, 1_000_000);

  const e = validateRule(fallbackParse(`buy 0.3 sol of ${CA} if it stays above 50k for 30s`));
  assert.equal(e.ok, true, e.errors.join());
  assert.equal(e.rule.filters.hold_above_usd_for_sec, 30);
  assert.equal(e.rule.filters.min_mcap_usd, 50000);
});

test('chips are plain English and include the fee line', () => {
  const v = validateRule({ trigger: 'new_coin', filters: { name_contains: 'cat', max_mcap_usd: 20000 }, action: { side: 'buy', amount_sol: 0.2 }, exits: { take_profit_x: 2 } });
  const c = ruleChips(v.rule);
  assert.equal(c[0], 'When a new coin launches');
  assert.ok(c.includes('mcap ≤ $20k'));
  assert.ok(c.includes('Buy 0.2 SOL'));
  assert.equal(c.at(-1), 'fee 0.5% → buys & burns $ENCLAVE');
});

test('schema + mint check sanity', () => {
  assert.deepEqual(RULE_JSON_SCHEMA.required, ['trigger', 'filters', 'action']);
  assert.equal(isValidMint(CA), true);
  assert.equal(isValidMint('0OIl' + CA.slice(4)), false);
});
