// Rule schema, strict validator/normalizer, plain-English chips, and a
// deterministic fallback parser (used only when the in-browser model can't run).
// Pure module: no DOM, no network. Unit-tested in test/rule.test.mjs.
import bs58 from 'bs58';

export const TRIGGERS = ['new_coin', 'graduation', 'coin_ca', 'any_trade'];
const FILTER_NUM = ['min_mcap_usd', 'max_mcap_usd', 'dev_buy_max_sol', 'min_buys_in_first_min', 'hold_above_usd_for_sec'];
const FILTER_STR = ['name_contains', 'ticker_contains'];

// JSON schema handed to the model (grammar-constrained decoding in WebLLM / xgrammar).
export const RULE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    trigger: { type: 'string', enum: TRIGGERS },
    filters: {
      type: 'object',
      properties: {
        min_mcap_usd: { type: 'number' },
        max_mcap_usd: { type: 'number' },
        name_contains: { type: 'string' },
        ticker_contains: { type: 'string' },
        dev_buy_max_sol: { type: 'number' },
        min_buys_in_first_min: { type: 'integer' },
        hold_above_usd_for_sec: { type: 'integer' },
      },
      additionalProperties: false,
    },
    action: {
      type: 'object',
      properties: {
        side: { type: 'string', enum: ['buy', 'sell'] },
        amount_sol: { type: 'number' },
        percent: { type: 'number' },
      },
      required: ['side'],
      additionalProperties: false,
    },
    exits: {
      type: 'object',
      properties: {
        take_profit_x: { type: 'number' },
        stop_loss_pct: { type: 'number' },
        max_hold_min: { type: 'number' },
      },
      additionalProperties: false,
    },
    max_trades: { type: 'integer' },
    ca: { type: 'string' },
  },
  required: ['trigger', 'filters', 'action'],
  additionalProperties: false,
};

export const SYSTEM_PROMPT = `You convert a trader's plain-English rule for pump.fun (Solana memecoins) into ONE JSON object. Output JSON only.
Schema:
{"trigger":"new_coin"|"graduation"|"coin_ca"|"any_trade",
 "filters":{"min_mcap_usd"?:number,"max_mcap_usd"?:number,"name_contains"?:string,"ticker_contains"?:string,"dev_buy_max_sol"?:number,"min_buys_in_first_min"?:integer,"hold_above_usd_for_sec"?:integer},
 "action":{"side":"buy"|"sell","amount_sol"?:number,"percent"?:number},
 "exits"?:{"take_profit_x"?:number,"stop_loss_pct"?:number,"max_hold_min"?:number},
 "max_trades"?:integer,"ca"?:string}
Meanings:
- new_coin: fires when a new coin launches. graduation: fires when a coin graduates/migrates to PumpSwap.
- coin_ca: fires once when the coin with address "ca" matches the filters. any_trade: fires on every trade of coin "ca" that matches the filters.
- mcap values are in US dollars ("50k" = 50000, "1.2m" = 1200000).
- dev_buy_max_sol: the creator's own first buy must be at most this many SOL.
- min_buys_in_first_min: at least this many buys in the coin's first 60 seconds.
- hold_above_usd_for_sec: market cap must stay above min_mcap_usd for this many seconds.
- buy uses amount_sol. sell uses percent of the bag (100 = everything).
- take_profit_x: sell when market cap is this multiple of the entry (2x = 2). stop_loss_pct: sell when down this percent. max_hold_min: sell after this many minutes.
- Only include fields the user actually said. Never invent a ca.
Examples:
"buy 0.2 sol of every new coin with cat in the name if dev buy under 1 sol, take profit 2x, stop loss 30%" -> {"trigger":"new_coin","filters":{"name_contains":"cat","dev_buy_max_sol":1},"action":{"side":"buy","amount_sol":0.2},"exits":{"take_profit_x":2,"stop_loss_pct":30}}
"when a coin graduates above 80k buy 0.5 sol, sell after 20 minutes, max 3 trades" -> {"trigger":"graduation","filters":{"min_mcap_usd":80000},"action":{"side":"buy","amount_sol":0.5},"exits":{"max_hold_min":20},"max_trades":3}
"sell 50% of 7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr when mcap hits 1m" -> {"trigger":"coin_ca","ca":"7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr","filters":{"min_mcap_usd":1000000},"action":{"side":"sell","percent":50}}`;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
function toNum(v) {
  if (isNum(v)) return v;
  if (typeof v === 'string') {
    const m = v.trim().toLowerCase().replace(/[$,\s]/g, '').match(/^(-?\d*\.?\d+)([km]?)$/);
    if (m) return parseFloat(m[1]) * (m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1);
  }
  return undefined;
}

export function isValidMint(s) {
  if (typeof s !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false;
  try { return bs58.decode(s).length === 32; } catch { return false; }
}

/**
 * Validate + normalize a raw object (from the model or the fallback parser).
 * opts.maxSolPerTrade clamps buy size (hard cap, default 1 SOL).
 * Returns { ok, rule, errors[], warnings[] }. Never throws.
 */
export function validateRule(raw, opts = {}) {
  const maxSol = isNum(opts.maxSolPerTrade) && opts.maxSolPerTrade > 0 ? opts.maxSolPerTrade : 1;
  const errors = [], warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, rule: null, errors: ['not a JSON object'], warnings };

  for (const k of Object.keys(raw)) {
    if (!['trigger', 'filters', 'action', 'exits', 'max_trades', 'ca'].includes(k)) warnings.push(`ignored unknown field "${k}"`);
  }
  const rule = { trigger: raw.trigger, filters: {}, action: {} };
  if (!TRIGGERS.includes(rule.trigger)) errors.push(`trigger must be one of ${TRIGGERS.join(', ')}`);

  // filters
  const f = raw.filters && typeof raw.filters === 'object' ? raw.filters : {};
  for (const k of Object.keys(f)) {
    const v = f[k];
    if (v === null || v === undefined || v === '') continue;
    if (FILTER_NUM.includes(k)) {
      const n = toNum(v);
      if (!isNum(n) || n < 0) { errors.push(`filters.${k} must be a positive number`); continue; }
      rule.filters[k] = (k === 'min_buys_in_first_min' || k === 'hold_above_usd_for_sec') ? Math.round(n) : n;
    } else if (FILTER_STR.includes(k)) {
      const s = String(v).trim().replace(/^\$/, '');
      if (!s) continue;
      if (s.length > 32) { errors.push(`filters.${k} too long`); continue; }
      rule.filters[k] = s;
    } else warnings.push(`ignored unknown filter "${k}"`);
  }
  const F = rule.filters;
  if (isNum(F.min_mcap_usd) && isNum(F.max_mcap_usd) && F.min_mcap_usd > F.max_mcap_usd) errors.push('min mcap is above max mcap');
  if (F.min_buys_in_first_min > 1000) errors.push('min_buys_in_first_min too large');
  if (isNum(F.hold_above_usd_for_sec)) {
    if (F.hold_above_usd_for_sec > 600) errors.push('hold_above_usd_for_sec max is 600');
    if (!isNum(F.min_mcap_usd)) errors.push('hold_above_usd_for_sec needs min_mcap_usd (the level to hold above)');
  }

  // action
  const a = raw.action && typeof raw.action === 'object' ? raw.action : {};
  const side = typeof a.side === 'string' ? a.side.toLowerCase() : a.side;
  if (side !== 'buy' && side !== 'sell') errors.push('action.side must be buy or sell');
  rule.action.side = side;
  if (side === 'buy') {
    const amt = toNum(a.amount_sol);
    if (!isNum(amt) || amt <= 0) errors.push('a buy needs action.amount_sol > 0');
    else if (amt > maxSol) { warnings.push(`buy size ${amt} SOL clamped to your cap of ${maxSol} SOL`); rule.action.amount_sol = maxSol; }
    else rule.action.amount_sol = amt;
    if (a.percent !== undefined) warnings.push('percent ignored on a buy');
  } else if (side === 'sell') {
    let pct = a.percent === undefined || a.percent === null ? 100 : toNum(a.percent);
    if (!isNum(pct) || pct <= 0 || pct > 100) errors.push('sell percent must be 1–100');
    else rule.action.percent = Math.round(pct * 100) / 100;
    if (a.amount_sol !== undefined) warnings.push('amount_sol ignored on a sell (sells use % of bag)');
  }

  // ca
  if (raw.ca !== undefined && raw.ca !== null && raw.ca !== '') {
    const ca = String(raw.ca).trim();
    if (!isValidMint(ca)) errors.push('ca is not a valid Solana address');
    else rule.ca = ca;
  }
  if ((rule.trigger === 'coin_ca' || rule.trigger === 'any_trade') && !rule.ca) errors.push(`${rule.trigger} needs a coin address (ca)`);
  if ((rule.trigger === 'new_coin' || rule.trigger === 'graduation') && rule.ca) { warnings.push('ca ignored for this trigger'); delete rule.ca; }
  if (side === 'sell' && (rule.trigger === 'new_coin' || rule.trigger === 'graduation')) errors.push('sell rules need a specific coin (coin_ca / any_trade)');

  // exits
  const e = raw.exits && typeof raw.exits === 'object' ? raw.exits : null;
  if (e) {
    const ex = {};
    const tp = toNum(e.take_profit_x), sl = toNum(e.stop_loss_pct), mh = toNum(e.max_hold_min);
    if (e.take_profit_x != null) { if (!isNum(tp) || tp <= 1 || tp > 1000) errors.push('take_profit_x must be >1 (e.g. 2 = 2x)'); else ex.take_profit_x = tp; }
    if (e.stop_loss_pct != null) { if (!isNum(sl) || sl <= 0 || sl >= 100) errors.push('stop_loss_pct must be 1–99'); else ex.stop_loss_pct = sl; }
    if (e.max_hold_min != null) { if (!isNum(mh) || mh <= 0 || mh > 1440) errors.push('max_hold_min must be 1–1440'); else ex.max_hold_min = mh; }
    if (Object.keys(ex).length) {
      if (side === 'sell') warnings.push('exits ignored on a sell rule');
      else rule.exits = ex;
    }
  }

  // max_trades
  const defMax = rule.trigger === 'coin_ca' ? 1 : 3;
  if (raw.max_trades != null) {
    const m = toNum(raw.max_trades);
    if (!isNum(m) || m < 1 || m > 100) errors.push('max_trades must be 1–100');
    else rule.max_trades = Math.round(m);
  } else rule.max_trades = defMax;

  return { ok: errors.length === 0, rule: errors.length ? null : rule, errors, warnings };
}

const usd = (n) => n >= 1e6 ? `$${+(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${+(n / 1e3).toFixed(1)}k` : `$${n}`;
const short = (s) => `${s.slice(0, 4)}…${s.slice(-4)}`;

/** Plain-English chips the user confirms before arming. */
export function ruleChips(rule, feeLabel = 'fee 0.5% → buys & burns $ENCLAVE') {
  const c = [];
  const t = rule.trigger;
  c.push(t === 'new_coin' ? 'When a new coin launches' : t === 'graduation' ? 'When a coin graduates' :
    t === 'coin_ca' ? `When ${short(rule.ca)} matches` : `On every trade of ${short(rule.ca)}`);
  const F = rule.filters || {};
  if (F.name_contains) c.push(`name contains “${F.name_contains}”`);
  if (F.ticker_contains) c.push(`ticker contains “${F.ticker_contains}”`);
  if (F.min_mcap_usd != null) c.push(`mcap ≥ ${usd(F.min_mcap_usd)}`);
  if (F.max_mcap_usd != null) c.push(`mcap ≤ ${usd(F.max_mcap_usd)}`);
  if (F.dev_buy_max_sol != null) c.push(`dev buy ≤ ${F.dev_buy_max_sol} SOL`);
  if (F.min_buys_in_first_min != null) c.push(`≥ ${F.min_buys_in_first_min} buys in first minute`);
  if (F.hold_above_usd_for_sec != null) c.push(`holds above ${usd(F.min_mcap_usd)} for ${F.hold_above_usd_for_sec}s`);
  if (rule.action.side === 'buy') c.push(`Buy ${rule.action.amount_sol} SOL`);
  else c.push(`Sell ${rule.action.percent}% of bag`);
  const E = rule.exits || {};
  if (E.take_profit_x) c.push(`take profit at ${E.take_profit_x}×`);
  if (E.stop_loss_pct) c.push(`stop loss −${E.stop_loss_pct}%`);
  if (E.max_hold_min) c.push(`sell after ${E.max_hold_min} min`);
  c.push(`max ${rule.max_trades} trade${rule.max_trades === 1 ? '' : 's'}`);
  c.push(feeLabel);
  return c;
}

/** Extract the first JSON object from model text (handles ```json fences / <think> blocks). */
export function extractJson(text) {
  if (typeof text !== 'string') return null;
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = t.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) { try { return JSON.parse(t.slice(start, i + 1)); } catch { return null; } }
  }
  return null;
}

// ---- Deterministic fallback parser (no model). Covers the common phrasings. ----
const MONEY = String.raw`\$?\s*(\d+(?:\.\d+)?)\s*([km])?`;
const money = (n, s) => parseFloat(n) * (s?.toLowerCase() === 'k' ? 1e3 : s?.toLowerCase() === 'm' ? 1e6 : 1);

export function fallbackParse(text) {
  const s = ` ${String(text || '').replace(/\s+/g, ' ')} `;
  const low = s.toLowerCase();
  const out = { filters: {}, action: {} };
  const caM = s.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
  if (caM && isValidMint(caM[0])) out.ca = caM[0];

  if (out.ca) out.trigger = /\b(every|each|any) (trade|buy|sell)\b/.test(low) ? 'any_trade' : 'coin_ca';
  else if (/graduat|migrat|bond(s|ed|ing)? |hits raydium|pumpswap/.test(low)) out.trigger = 'graduation';
  else out.trigger = 'new_coin';

  out.action.side = /\b(sell|dump|exit|take profit on)\b/.test(low) && !/\bbuy\b/.test(low.split(/sell/)[0]) ? 'sell' : 'buy';
  if (out.action.side === 'buy') {
    const m = low.match(/buy\s+(?:in\s+)?(?:with\s+)?(\d*\.?\d+)\s*(?:sol|◎)/) || low.match(/(\d*\.?\d+)\s*sol\b(?!\s*dev)/);
    if (m) out.action.amount_sol = parseFloat(m[1]);
  } else {
    const m = low.match(/sell\s+(\d+(?:\.\d+)?)\s*%/) || low.match(/(\d+(?:\.\d+)?)\s*%\s*(?:of\s+(?:my\s+)?(?:bag|position|tokens))/);
    out.action.percent = m ? parseFloat(m[1]) : (/\bhalf\b/.test(low) ? 50 : 100);
  }

  let m;
  if ((m = low.match(new RegExp(String.raw`(?:mcap|market ?cap|mc)?\s*(?:under|below|less than|<|max(?:imum)?|up to)\s*` + MONEY + String.raw`\s*(?:mcap|market ?cap|mc)?`)))) {
    if (/mcap|market ?cap|mc|\$|k\b|m\b/.test(m[0])) out.filters.max_mcap_usd = money(m[1], m[2]);
  }
  if ((m = low.match(new RegExp(String.raw`(?:above|over|>|at least|hits|reaches|crosses|min(?:imum)?)\s*` + MONEY)))) {
    const v = money(m[1], m[2]);
    if (v >= 1000) out.filters.min_mcap_usd = v;
  }
  if ((m = low.match(/(?:name[ds]?|called|with)\s+(?:contains?\s+|has\s+|including\s+)?["“'‘]?([a-z0-9]{2,32})["”'’]?(?:\s+in (?:the|its) name)?/))) {
    const w = m[1];
    if (!['the', 'a', 'dev', 'sol', 'mcap', 'over', 'under', 'at', 'more', 'less', 'max'].includes(w) && !/^\d/.test(w)) out.filters.name_contains = w;
  }
  if ((m = s.match(/(?:ticker|symbol)\s+(?:contains?\s+|has\s+|is\s+)?["“']?\$?([A-Za-z0-9]{1,16})/i))) out.filters.ticker_contains = m[1];
  else if ((m = s.match(/(?:^|\s)\$([A-Za-z][A-Za-z0-9]{0,15})\b/)) && !/\$\s*\d/.test(m[0])) out.filters.ticker_contains = m[1];
  if ((m = low.match(/dev(?:'s)? (?:buy|bought|buys)\s*(?:is\s+)?(?:under|below|less than|<|max|at most|<=)?\s*(\d*\.?\d+)\s*sol/))) out.filters.dev_buy_max_sol = parseFloat(m[1]);
  if ((m = low.match(/(\d+)\+?\s*buys?\s+in\s+(?:the\s+)?first\s+(?:minute|min|60\s*s)/))) out.filters.min_buys_in_first_min = parseInt(m[1], 10);
  if ((m = low.match(new RegExp(String.raw`(?:stays?|holds?|above)\s+(?:above\s+)?` + MONEY + String.raw`\s*(?:mcap|market ?cap)?\s+for\s+(\d+)\s*(s|sec|seconds|m|min|minutes)\b`)))) {
    out.filters.min_mcap_usd = money(m[1], m[2]);
    out.filters.hold_above_usd_for_sec = parseInt(m[3], 10) * (/^m/.test(m[4]) ? 60 : 1);
  }

  const ex = {};
  if ((m = low.match(/(?:take profit|tp|sell)\s*(?:at|@)?\s*(\d+(?:\.\d+)?)\s*x\b/) || low.match(/\b(\d+(?:\.\d+)?)\s*x\b/))) ex.take_profit_x = parseFloat(m[1]);
  if ((m = low.match(/(?:stop[- ]?loss|sl|stop)\s*(?:at|of)?\s*-?(\d+(?:\.\d+)?)\s*%/) || low.match(/(?:down|drops?)\s*(\d+(?:\.\d+)?)\s*%/))) ex.stop_loss_pct = parseFloat(m[1]);
  if ((m = low.match(/(?:after|hold(?: for)?|max hold|within|sell in)\s*(\d+(?:\.\d+)?)\s*(m|min|mins|minutes|h|hr|hrs|hours)\b/))) ex.max_hold_min = parseFloat(m[1]) * (/^h/.test(m[2]) ? 60 : 1);
  if (Object.keys(ex).length) out.exits = ex;

  if ((m = low.match(/(?:max|up to|at most|only)\s*(\d+)\s*(?:trades?|times|coins|buys)/))) out.max_trades = parseInt(m[1], 10);
  else if (/\b(once|one time)\b/.test(low)) out.max_trades = 1;
  return out;
}
