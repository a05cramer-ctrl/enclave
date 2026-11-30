// Rule engine. Pure logic: feed events in, trade intents out. Time is injected
// so it is unit-testable. All evaluation happens in the tab.
const FIRST_MIN_MS = 60_000;
const CANDIDATE_TTL_MS = 120_000;
const MAX_CANDIDATES = 40;
const ANY_TRADE_COOLDOWN_MS = 10_000;

export class Engine {
  constructor({ now = () => Date.now(), solUsd = () => 0, emit = () => {}, log = () => {} } = {}) {
    this.now = now; this.solUsd = solUsd; this.emit = emit; this.log = log;
    this.rules = [];          // { id, rule, armed, fired, firedMints:Set, lastFire }
    this.candidates = new Map(); // mint -> { mint, name, symbol, created, devBuySol, buyTimes:[], mcapSol, aboveSince, ruleIds:Set, expires }
    this.positions = new Map();  // mint -> { mint, symbol, ruleId, entryMcapSol, mcapSol, openedAt, exits, closing }
    this.meta = new Map();       // mint -> { name, symbol } (from create events)
    this.lastMcap = new Map();   // mint -> mcapSol
  }

  setRules(list) {
    const prev = new Map(this.rules.map((r) => [r.id, r]));
    this.rules = list.map((r) => {
      const p = prev.get(r.id);
      return { id: r.id, rule: r.rule, armed: !!r.armed, fired: r.fired ?? p?.fired ?? 0, firedMints: p?.firedMints || new Set(r.firedMints || []), lastFire: p?.lastFire || 0 };
    });
  }

  armedRules(trigger) { return this.rules.filter((r) => r.armed && r.rule.trigger === trigger && r.fired < r.rule.max_trades); }

  /** Mints the feed should subscribe to (subscribeTokenTrade). */
  wantedMints() {
    const s = new Set([...this.candidates.keys(), ...this.positions.keys()]);
    for (const r of this.rules) if (r.armed && r.rule.ca && r.fired < r.rule.max_trades) s.add(r.rule.ca);
    return s;
  }

  usd(mcapSol) { const p = this.solUsd(); return p > 0 && mcapSol > 0 ? mcapSol * p : null; }

  // ---------- static filters (known at event time) ----------
  staticPass(rule, ev) {
    const F = rule.filters || {};
    const name = (ev.name ?? this.meta.get(ev.mint)?.name);
    const symbol = (ev.symbol ?? this.meta.get(ev.mint)?.symbol);
    if (F.name_contains) { if (name == null || !String(name).toLowerCase().includes(F.name_contains.toLowerCase())) return 'name'; }
    if (F.ticker_contains) { if (symbol == null || !String(symbol).toLowerCase().includes(F.ticker_contains.toLowerCase())) return 'ticker'; }
    if (F.dev_buy_max_sol != null && rule.trigger === 'new_coin') { if (!(ev.solAmount <= F.dev_buy_max_sol)) return 'dev_buy'; }
    return null;
  }

  // ---------- dynamic filters (need live trades) ----------
  needsWatch(rule) {
    const F = rule.filters || {};
    return F.min_buys_in_first_min != null || F.hold_above_usd_for_sec != null || F.min_mcap_usd != null || F.max_mcap_usd != null;
  }

  dynamicState(rule, c) {
    // returns 'pass' | 'wait' | 'fail'
    const F = rule.filters || {}, now = this.now();
    const usd = this.usd(c.mcapSol);
    if ((F.min_mcap_usd != null || F.max_mcap_usd != null) && usd == null) return 'wait';
    if (F.max_mcap_usd != null && usd > F.max_mcap_usd) return rule.trigger === 'new_coin' ? 'fail' : 'wait';
    if (F.min_buys_in_first_min != null) {
      const n = c.buyTimes.filter((t) => t - c.created <= FIRST_MIN_MS).length;
      if (n < F.min_buys_in_first_min) return now - c.created > FIRST_MIN_MS ? 'fail' : 'wait';
    }
    if (F.min_mcap_usd != null && usd < F.min_mcap_usd) return 'wait';
    if (F.hold_above_usd_for_sec != null) {
      if (c.aboveSince == null || now - c.aboveSince < F.hold_above_usd_for_sec * 1000) return 'wait';
    }
    return 'pass';
  }

  addCandidate(entry, ev) {
    let c = this.candidates.get(ev.mint);
    if (!c) {
      if (this.candidates.size >= MAX_CANDIDATES) { this.log({ type: 'skip', msg: `watch list full, skipped ${ev.symbol || ev.mint}` }); return; }
      const ttl = Math.max(CANDIDATE_TTL_MS, ((entry.rule.filters.hold_above_usd_for_sec || 0) * 1000) + CANDIDATE_TTL_MS);
      c = { mint: ev.mint, name: ev.name, symbol: ev.symbol, created: this.now(), devBuySol: ev.solAmount, buyTimes: [], mcapSol: ev.marketCapSol || 0, aboveSince: null, ruleIds: new Set(), expires: this.now() + ttl };
      if (ev.txType === 'create' && ev.solAmount > 0) c.buyTimes.push(this.now());
      this.candidates.set(ev.mint, c);
      this.updateAbove(c);
    }
    c.ruleIds.add(entry.id);
    this.log({ type: 'watch', mint: ev.mint, msg: `watching ${ev.symbol ? '$' + ev.symbol : ev.mint.slice(0, 6)} for rule ${entry.id}` });
    this.evalCandidate(c);
  }

  updateAbove(c) {
    for (const id of c.ruleIds.size ? c.ruleIds : []) {
      const r = this.rules.find((x) => x.id === id);
      const min = r?.rule.filters.min_mcap_usd;
      if (min == null) continue;
      const usd = this.usd(c.mcapSol);
      if (usd != null && usd >= min) { if (c.aboveSince == null) c.aboveSince = this.now(); } else c.aboveSince = null;
    }
  }

  evalCandidate(c) {
    for (const id of [...c.ruleIds]) {
      const r = this.rules.find((x) => x.id === id);
      if (!r || !r.armed || r.fired >= r.rule.max_trades) { c.ruleIds.delete(id); continue; }
      const st = this.dynamicState(r.rule, c);
      if (st === 'pass') { c.ruleIds.delete(id); this.fire(r, c.mint, c.mcapSol, c.symbol, 'filters met'); }
      else if (st === 'fail') { c.ruleIds.delete(id); this.log({ type: 'skip', mint: c.mint, msg: `${c.symbol ? '$' + c.symbol : c.mint.slice(0, 6)} failed live filters (rule ${id})` }); }
    }
    if (!c.ruleIds.size) this.candidates.delete(c.mint);
  }

  fire(r, mint, mcapSol, symbol, reason) {
    if (r.firedMints.has(mint) && r.rule.trigger !== 'any_trade') return;
    const now = this.now();
    if (r.rule.trigger === 'any_trade' && now - r.lastFire < ANY_TRADE_COOLDOWN_MS) return;
    r.fired++; r.firedMints.add(mint); r.lastFire = now;
    const a = r.rule.action;
    const intent = { ruleId: r.id, side: a.side, mint, symbol, mcapSol, reason, exits: r.rule.exits || null, at: now };
    if (a.side === 'buy') intent.amountSol = a.amount_sol; else intent.percent = a.percent;
    this.log({ type: 'trigger', mint, msg: `rule ${r.id} fired on ${symbol ? '$' + symbol : mint.slice(0, 6)} (${reason})` });
    this.emit(intent);
  }

  /** Called by the trader when a rule-intent was blocked before sending (cap, stop) so it doesn't burn a slot. */
  release(ruleId, mint) {
    const r = this.rules.find((x) => x.id === ruleId);
    if (r && r.fired > 0) { r.fired--; r.firedMints.delete(mint); }
  }

  // ---------- feed handlers ----------
  onNewToken(ev) {
    if (!ev?.mint) return;
    this.meta.set(ev.mint, { name: ev.name, symbol: ev.symbol });
    if (this.meta.size > 5000) this.meta.delete(this.meta.keys().next().value);
    if (ev.marketCapSol) this.lastMcap.set(ev.mint, ev.marketCapSol);
    for (const r of this.armedRules('new_coin')) {
      const why = this.staticPass(r.rule, ev);
      if (why) continue;
      if (this.needsWatch(r.rule)) this.addCandidate(r, ev);
      else this.fire(r, ev.mint, ev.marketCapSol, ev.symbol, 'new coin');
    }
  }

  onMigration(ev) {
    if (!ev?.mint) return;
    for (const r of this.armedRules('graduation')) {
      const meta = this.meta.get(ev.mint) || {};
      const e = { ...ev, name: ev.name ?? meta.name, symbol: ev.symbol ?? meta.symbol };
      if (this.staticPass(r.rule, e)) continue;
      if (this.needsWatch(r.rule)) this.addCandidate(r, { ...e, marketCapSol: this.lastMcap.get(ev.mint) || 0 });
      else this.fire(r, ev.mint, this.lastMcap.get(ev.mint) || 0, e.symbol, 'graduated');
    }
  }

  onTrade(ev) {
    if (!ev?.mint || !(ev.marketCapSol > 0)) return;
    this.lastMcap.set(ev.mint, ev.marketCapSol);
    const c = this.candidates.get(ev.mint);
    if (c) {
      c.mcapSol = ev.marketCapSol;
      if (ev.txType === 'buy') c.buyTimes.push(this.now());
      this.updateAbove(c);
      this.evalCandidate(c);
    }
    const p = this.positions.get(ev.mint);
    if (p) { p.mcapSol = ev.marketCapSol; this.checkExits(p); }
    for (const r of this.rules) {
      if (!r.armed || r.rule.ca !== ev.mint || r.fired >= r.rule.max_trades) continue;
      if (r.rule.trigger !== 'coin_ca' && r.rule.trigger !== 'any_trade') continue;
      const pseudo = { mint: ev.mint, created: 0, buyTimes: [], mcapSol: ev.marketCapSol, aboveSince: r._above ?? null };
      const min = r.rule.filters.min_mcap_usd, usd = this.usd(ev.marketCapSol);
      if (min != null && usd != null && usd >= min) { if (r._above == null) r._above = this.now(); } else r._above = null;
      pseudo.aboveSince = r._above;
      const st = this.dynamicStateCa(r.rule, pseudo);
      if (st === 'pass') this.fire(r, ev.mint, ev.marketCapSol, this.meta.get(ev.mint)?.symbol, r.rule.trigger === 'any_trade' ? `${ev.txType} trade` : 'conditions met');
    }
  }

  dynamicStateCa(rule, c) {
    const F = rule.filters || {};
    const usd = this.usd(c.mcapSol);
    if ((F.min_mcap_usd != null || F.max_mcap_usd != null) && usd == null) return 'wait';
    if (F.max_mcap_usd != null && usd > F.max_mcap_usd) return 'wait';
    if (F.min_mcap_usd != null && usd < F.min_mcap_usd) return 'wait';
    if (F.hold_above_usd_for_sec != null && (c.aboveSince == null || this.now() - c.aboveSince < F.hold_above_usd_for_sec * 1000)) return 'wait';
    return 'pass';
  }

  // ---------- positions & exits ----------
  openPosition({ mint, symbol, ruleId, mcapSol, exits }) {
    this.positions.set(mint, { mint, symbol, ruleId, entryMcapSol: mcapSol || this.lastMcap.get(mint) || 0, mcapSol: mcapSol || 0, openedAt: this.now(), exits: exits || null, closing: false });
  }
  closePosition(mint) { this.positions.delete(mint); }

  checkExits(p) {
    if (p.closing || !p.exits || (p.retryAt && this.now() < p.retryAt)) return;
    const E = p.exits; let why = null;
    if (p.entryMcapSol > 0 && p.mcapSol > 0) {
      const x = p.mcapSol / p.entryMcapSol;
      if (E.take_profit_x && x >= E.take_profit_x) why = `take profit ${x.toFixed(2)}×`;
      else if (E.stop_loss_pct && x <= 1 - E.stop_loss_pct / 100) why = `stop loss ${((x - 1) * 100).toFixed(1)}%`;
    }
    if (!why && E.max_hold_min && this.now() - p.openedAt >= E.max_hold_min * 60_000) why = `max hold ${E.max_hold_min} min`;
    if (why) {
      p.closing = true;
      this.log({ type: 'exit', mint: p.mint, msg: `exit ${p.symbol ? '$' + p.symbol : p.mint.slice(0, 6)}: ${why}` });
      this.emit({ ruleId: p.ruleId, side: 'sell', mint: p.mint, symbol: p.symbol, percent: 100, mcapSol: p.mcapSol, reason: why, exit: true, at: this.now() });
    }
  }

  /** Exit failed to send: allow it to retry on the next event. */
  exitFailed(mint, retryMs = 15_000) { const p = this.positions.get(mint); if (p) { p.closing = false; p.retryAt = this.now() + retryMs; } }
  resetExits() { for (const p of this.positions.values()) { p.closing = false; p.retryAt = 0; } }

  tick() {
    const now = this.now();
    for (const c of [...this.candidates.values()]) {
      this.evalCandidate(c);
      if (this.candidates.has(c.mint) && now > c.expires) { this.candidates.delete(c.mint); this.log({ type: 'skip', mint: c.mint, msg: `stopped watching ${c.symbol ? '$' + c.symbol : c.mint.slice(0, 6)} (window over)` }); }
    }
    for (const p of this.positions.values()) this.checkExits(p);
  }
}
