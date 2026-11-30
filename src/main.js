// ENCLAVE app. netlog MUST be imported first so it wraps fetch/WebSocket before anything else runs.
import { onNet, netEntries, setSecretCanary, roleFor } from './netlog.js';
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import { ruleChips } from './lib/rule.js';
import { Engine } from './lib/engine.js';
import { checkIntent, clampMaxSol, DEFAULTS } from './lib/guard.js';
import { dbAll, dbPut, dbDel, dbGet, dbTrimLog } from './lib/db.js';
import { createTabWallet, importTabWallet, unlockTabWallet, loadVaultRecord, deleteVault, exportSecretB58 } from './lib/vault.js';
import { loadModel, parseRule, modelState } from './model.js';
import { PumpFeed } from './feed.js';
import { refreshSolUsd, solUsd, priceInfo } from './price.js';
import { initRpc, rpcLabel, getSolBalance } from './rpc.js';
import { connectPhantom, fundFromPhantom, provider } from './phantom.js';
import { executeTrade, withdrawAll } from './trade.js';
import { initLinks, countNet, renderStats } from './site.js';

const cfg = Object.assign({ FEE_WALLET: '', EXTRA_PROGRAMS: [] }, window.ENCLAVE_CFG || {});
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hhmmss = (t) => new Date(t).toTimeString().slice(0, 8);
const shortA = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const solscan = (sig) => `https://solscan.io/tx/${sig}`;

const S = {
  mode: 'tab', keypair: null, phantomPk: null, balance: 0, stopped: false,
  settings: { ...DEFAULTS }, rules: [], tradeTimes: [], busyMints: new Set(), pendingRule: null, launches: [],
};
const owner = () => (S.mode === 'tab' ? S.keypair?.publicKey.toBase58() : S.phantomPk);
const feeWalletValid = (() => { try { return !!cfg.FEE_WALLET && !!new PublicKey(cfg.FEE_WALLET); } catch { return false; } })();

// Canary: the tab wallet's secret in every encoding we can think of.
setSecretCanary(() => {
  if (!S.keypair) return [];
  const sk = S.keypair.secretKey;
  return [bs58.encode(sk), btoa(String.fromCharCode(...sk)), Array.from(sk).join(','), bs58.encode(sk.slice(0, 32)), sk, sk.slice(0, 32)];
});

// ---------------- activity log ----------------
async function addLog(type, msg, sig) {
  const e = { t: Date.now(), type, msg, sig };
  try { await dbPut('log', e); } catch {}
  renderLogEntry(e, true);
}
function renderLogEntry(e, prepend) {
  const li = document.createElement('li');
  li.className = e.type;
  li.innerHTML = `<span class="t">${hhmmss(e.t)}</span><span>${esc(e.msg)}${e.sig ? ` · <a href="${solscan(e.sig)}" target="_blank" rel="noopener">Solscan</a>` : ''}</span>`;
  const ol = $('log');
  prepend ? ol.prepend(li) : ol.append(li);
  while (ol.children.length > 300) ol.lastChild.remove();
}

// ---------------- network panel ----------------
const hostCounts = new Map();
function renderNet(e) {
  hostCounts.set(e.host, (hostCounts.get(e.host) || 0) + 1);
  countNet(e);
  const li = document.createElement('li');
  li.className = e.kind;
  li.innerHTML = `<span>${hhmmss(e.t)}</span><span class="m">${esc(e.method)}</span><span class="p">${esc(e.host)}${esc(e.path || '')}</span>${e.note ? `<span class="note">${esc(e.note)}</span>` : ''}`;
  const ol = $('net');
  ol.prepend(li);
  while (ol.children.length > 120) ol.lastChild.remove();
  renderHosts();
}
let hostsQueued = false;
function renderHosts() {
  if (hostsQueued) return; hostsQueued = true;
  requestAnimationFrame(() => {
    hostsQueued = false;
    $('hosts').innerHTML = [...hostCounts.entries()].sort((a, b) => b[1] - a[1]).map(([h, c]) => {
      const role = roleFor(h);
      return `<li class="${role ? '' : 'unknown'}"><span class="dot"></span><span><span class="h">${esc(h || location.protocol.replace(":", ""))}</span><span class="role">${esc(role || 'unexpected host')}</span></span><span class="c">${c}</span></li>`;
    }).join('');
  });
}

// ---------------- pills / banners ----------------
function pill(id, cls, text) { const p = $(id); p.className = `pill ${cls}`; p.querySelector('span').textContent = text; p.title = text; }
function refreshBanners() {
  $('banner-fee').classList.toggle('hidden', feeWalletValid);
  $('banner-stop').classList.toggle('hidden', !S.stopped);
  const armed = S.rules.some((r) => r.armed);
  $('banner-armed').classList.toggle('hidden', !armed || S.stopped);
  $('btn-stop').classList.toggle('on', S.stopped);
  $('btn-stop').textContent = S.stopped ? 'STOPPED' : 'STOP';
}

// ---------------- model ----------------
function onModel(st) {
  const box = $('modelbox');
  box.className = `modelbox ${st.status}`;
  const pct = Math.round((st.progress || 0) * 100);
  if (st.status === 'loading') {
    $('mb-title').textContent = st.cached ? 'Loading model from cache' : 'Downloading model (first time only)';
    $('mb-pct').textContent = `${pct}%`; $('mb-bar').style.width = `${pct}%`; $('mb-text').textContent = st.text || '';
    pill('pill-model', 'busy', `${pct}%`);
  } else if (st.status === 'ready') {
    $('mb-title').textContent = 'Model running on your GPU'; $('mb-pct').textContent = '100%'; $('mb-bar').style.width = '100%';
    $('mb-text').textContent = `${st.modelId} — model running on your GPU — offline-capable. Cached in this browser.`;
    pill('pill-model', 'ok', 'on your GPU');
  } else if (st.status === 'unsupported' || st.status === 'error') {
    $('mb-title').textContent = st.status === 'unsupported' ? 'No WebGPU here' : 'Model failed to load';
    $('mb-pct').textContent = '';
    $('mb-text').textContent = `${st.error || ''} — rules are parsed by the built-in pattern parser instead (still 100% in this tab). Chrome/Edge desktop runs the model.`;
    pill('pill-model', 'bad', st.status === 'unsupported' ? 'no WebGPU · pattern parser' : 'error · pattern parser');
  }
}

// ---------------- rules ----------------
const EXAMPLES = [
  'buy 0.1 sol of every new coin with cat in the name, dev buy under 1 sol, take profit 2x, stop loss 30%',
  'when a coin graduates above 80k buy 0.25 sol, sell after 20 minutes, max 3 trades',
  'buy 0.2 sol of new coins with 15 buys in the first minute, tp 3x, sl 40%',
];
function renderExamples() {
  $('examples').innerHTML = EXAMPLES.map((e, i) => `<button data-i="${i}">${esc(e.length > 46 ? e.slice(0, 44) + '…' : e)}</button>`).join('');
  $('examples').onclick = (ev) => { const i = ev.target?.dataset?.i; if (i != null) { $('rule-text').value = EXAMPLES[i]; $('rule-text').focus(); } };
}

function chipHtml(rule) {
  return ruleChips(rule).map((c, i, a) => `<span class="chip ${i === 0 ? 'trig' : i === a.length - 1 ? 'fee' : ''}">${esc(c)}</span>`).join('');
}

async function onParse() {
  const text = $('rule-text').value.trim();
  if (!text) return;
  $('btn-parse').disabled = true; $('btn-parse').textContent = 'Parsing…';
  try {
    const res = await parseRule(text, { maxSolPerTrade: S.settings.maxSolPerTrade });
    S.pendingRule = res.ok ? { text, rule: res.rule, source: res.source } : null;
    $('parsed').classList.remove('hidden');
    $('parse-src').textContent = res.source === 'model' ? `parsed by ${modelState.modelId} on your GPU` : 'parsed by the in-tab pattern parser';
    $('chips').innerHTML = res.ok ? chipHtml(res.rule) : '';
    $('parse-msgs').innerHTML = [...res.errors.map((e) => `<div class="err">✕ ${esc(e)}</div>`), ...res.warnings.map((w) => `<div class="wrn">! ${esc(w)}</div>`), res.note ? `<div class="wrn">${esc(res.note)}</div>` : ''].join('');
    $('parsed-json').textContent = JSON.stringify(res.ok ? res.rule : res.raw, null, 2);
    $('chk-confirm').checked = false;
    updateArmBtn();
  } finally { $('btn-parse').disabled = false; $('btn-parse').textContent = 'Parse rule'; }
}

function walletReady() { return S.mode === 'tab' ? !!S.keypair : !!S.phantomPk; }
function updateArmBtn() {
  const why = !S.pendingRule ? 'parse a valid rule first' : !feeWalletValid ? 'FEE_WALLET not set in config.js' : !walletReady() ? 'unlock or connect a wallet first' : S.stopped ? 'clear STOP first' : !$('chk-confirm').checked ? 'tick the confirm box' : '';
  $('btn-arm').disabled = !!why; $('btn-arm').title = why;
}

async function onArm() {
  if (!S.pendingRule || !feeWalletValid) return;
  const id = 'R' + Math.random().toString(36).slice(2, 6).toUpperCase();
  const r = { id, text: S.pendingRule.text, rule: S.pendingRule.rule, source: S.pendingRule.source, armed: true, fired: 0, created: Date.now() };
  S.rules.push(r); await dbPut('rules', r);
  S.pendingRule = null; $('parsed').classList.add('hidden'); $('rule-text').value = '';
  syncEngine(); renderRules(); refreshBanners(); armSideEffects();
  addLog('info', `armed rule ${id}: ${r.text}`);
}

function renderRules() {
  if (!S.rules.length) { $('rules').innerHTML = '<li class="muted">No rules yet.</li>'; return; }
  $('rules').innerHTML = S.rules.map((r) => {
    const live = engine.rules.find((x) => x.id === r.id);
    const fired = live?.fired ?? r.fired;
    return `<li><div class="rhead"><b>${r.id}</b><span class="badge ${r.armed ? 'on' : 'off'}">${r.armed ? 'armed' : 'off'}</span><span class="muted">${fired}/${r.rule.max_trades} trades</span>
      <span><button class="tiny ghost" data-act="toggle" data-id="${r.id}">${r.armed ? 'disarm' : 'arm'}</button><button class="tiny ghost danger" data-act="del" data-id="${r.id}">delete</button></span></div>
      <div class="chips">${chipHtml(r.rule)}</div></li>`;
  }).join('');
}
async function onRuleAction(ev) {
  const b = ev.target.closest('button'); if (!b) return;
  const r = S.rules.find((x) => x.id === b.dataset.id); if (!r) return;
  if (b.dataset.act === 'del') { S.rules = S.rules.filter((x) => x !== r); await dbDel('rules', r.id); addLog('info', `deleted rule ${r.id}`); }
  else {
    if (!r.armed && (S.stopped || !feeWalletValid || !walletReady())) { alert(S.stopped ? 'Clear STOP first.' : !feeWalletValid ? 'FEE_WALLET is not set in config.js.' : 'Unlock or connect a wallet first.'); return; }
    r.armed = !r.armed; await dbPut('rules', r); addLog('info', `${r.armed ? 'armed' : 'disarmed'} rule ${r.id}`);
  }
  syncEngine(); renderRules(); refreshBanners(); armSideEffects();
}

// ---------------- engine + trading ----------------
const engine = new Engine({
  solUsd,
  emit: (intent) => queueIntent(intent),
  log: (e) => addLog(e.type, e.msg),
});
function syncEngine() {
  engine.setRules(S.rules.map((r) => ({ id: r.id, rule: r.rule, armed: r.armed && !S.stopped, fired: engine.rules.find((x) => x.id === r.id)?.fired ?? r.fired })));
}
async function persistFired() {
  for (const r of S.rules) { const live = engine.rules.find((x) => x.id === r.id); if (live && live.fired !== r.fired) { r.fired = live.fired; await dbPut('rules', r); } }
  renderRules();
}

async function queueIntent(intent) {
  persistFired();
  const ok = checkIntent(intent, { stopped: S.stopped, feeWallet: feeWalletValid ? cfg.FEE_WALLET : '', maxSolPerTrade: S.settings.maxSolPerTrade, maxTradesPerHour: S.settings.maxTradesPerHour, balanceSol: S.balance, reserveSol: S.settings.reserveSol, tradeTimes: S.tradeTimes, now: Date.now() });
  if (!ok.ok) { addLog('skip', `blocked ${intent.side} ${intent.symbol ? '$' + intent.symbol : shortA(intent.mint)}: ${ok.reason}`); if (!intent.exit) engine.release(intent.ruleId, intent.mint); else if (!S.stopped) engine.exitFailed(intent.mint); persistFired(); return; }
  if (S.busyMints.has(intent.mint)) { addLog('skip', `already trading ${shortA(intent.mint)}, skipped`); if (intent.exit) engine.exitFailed(intent.mint); return; }
  if (!walletReady()) { addLog('error', 'wallet locked — trade skipped'); if (intent.exit) engine.exitFailed(intent.mint); return; }
  if (ok.amountSol) { if (ok.clamped) addLog('info', `buy clamped to ${ok.amountSol} SOL by your limits`); intent.amountSol = ok.amountSol; }
  S.busyMints.add(intent.mint);
  if (!intent.exit) S.tradeTimes.push(Date.now());
  try {
    const res = await executeTrade({
      intent, mode: S.mode, keypair: S.keypair, owner: owner(), feeWallet: cfg.FEE_WALLET,
      settings: { slippagePct: S.settings.slippagePct, priorityFeeSol: S.settings.priorityFeeSol }, extraPrograms: cfg.EXTRA_PROGRAMS,
      log: (m, sig) => addLog('info', m, sig),
    });
    addLog('trade', `${intent.side === 'buy' ? 'bought' : 'sold'} ${intent.symbol ? '$' + intent.symbol : shortA(intent.mint)} ${intent.side === 'buy' ? intent.amountSol + ' SOL' : intent.percent + '%'} — fee ${(res.feeLamports / 1e9).toFixed(6)} SOL (${res.feeMode}) — ${intent.reason}`, res.sig);
    if (intent.side === 'buy') engine.openPosition({ mint: intent.mint, symbol: intent.symbol, ruleId: intent.ruleId, mcapSol: intent.mcapSol, exits: intent.exits });
    else if (intent.exit || intent.percent >= 100) engine.closePosition(intent.mint);
    refreshBalance();
  } catch (e) {
    addLog('error', `${intent.side} ${intent.symbol ? '$' + intent.symbol : shortA(intent.mint)} failed: ${e.message}`, e.sig);
    if (intent.exit) engine.exitFailed(intent.mint);
  } finally { S.busyMints.delete(intent.mint); renderPositions(); }
}

function renderPositions() {
  const ps = [...engine.positions.values()];
  $('positions').innerHTML = ps.length ? ps.map((p) => {
    const x = p.entryMcapSol > 0 && p.mcapSol > 0 ? (p.mcapSol / p.entryMcapSol).toFixed(2) + '×' : '—';
    return `<li><span>${p.symbol ? '$' + esc(p.symbol) : shortA(p.mint)} <span class="muted">${x}</span></span><span><a href="https://pump.fun/coin/${p.mint}" target="_blank" rel="noopener">chart</a> <button class="tiny" data-sell="${p.mint}">sell 100%</button></span></li>`;
  }).join('') : '<li class="muted">None.</li>';
}

async function onStop() {
  if (S.stopped) return;
  S.stopped = true;
  for (const r of S.rules) if (r.armed) { r.armed = false; await dbPut('rules', r); }
  syncEngine(); renderRules(); refreshBanners(); armSideEffects(); updateArmBtn();
  addLog('error', 'STOP pressed — all rules disarmed, no trades will be sent');
}
function onUnstop() { S.stopped = false; engine.resetExits(); refreshBanners(); updateArmBtn(); addLog('info', 'stop cleared — re-arm rules to trade again'); }

// Wake lock + close warning while armed.
let wake = null;
async function armSideEffects() {
  const armed = S.rules.some((r) => r.armed) && !S.stopped;
  if (armed && 'wakeLock' in navigator && !wake) {
    try { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); $('wake-note').textContent = 'Screen wake lock on.'; }
    catch { $('wake-note').textContent = 'Keep the screen on.'; }
  } else if (!armed && wake) { wake.release(); wake = null; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') armSideEffects(); });
window.addEventListener('beforeunload', (e) => { if (S.rules.some((r) => r.armed) && !S.stopped) { e.preventDefault(); e.returnValue = 'Closing this tab stops your ENCLAVE bot.'; } });

// ---------------- wallet ----------------
async function showWallet() {
  $('w-tab').classList.toggle('hidden', S.mode !== 'tab');
  $('w-phantom').classList.toggle('hidden', S.mode !== 'phantom');
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === S.mode));
  if (S.mode === 'tab') {
    const rec = await loadVaultRecord().catch(() => null);
    $('w-new').classList.toggle('hidden', !!rec);
    $('w-locked').classList.toggle('hidden', !rec || !!S.keypair);
    $('w-open').classList.toggle('hidden', !S.keypair);
    if (rec) $('locked-addr').textContent = shortA(rec.pubkey);
    if (S.keypair) $('tab-addr').textContent = S.keypair.publicKey.toBase58();
  }
  updateArmBtn(); refreshBalance();
}
async function refreshBalance() {
  const o = owner(); if (!o) return;
  try { S.balance = await getSolBalance(o); } catch { return; }
  const txt = `${S.balance.toFixed(4)} SOL`;
  if (S.mode === 'tab') $('tab-bal').textContent = txt; else $('ph-bal').textContent = txt;
}
async function guarded(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { addLog('error', e.message); alert(e.message); } finally { btn.disabled = false; }
}

function bindWallet() {
  document.querySelectorAll('.tab').forEach((t) => t.onclick = async () => {
    if (S.rules.some((r) => r.armed)) { alert('Disarm your rules before switching wallet mode.'); return; }
    S.mode = t.dataset.mode; await dbPut('kv', { k: 'mode', v: S.mode }); showWallet();
  });
  $('btn-create').onclick = () => guarded($('btn-create'), async () => {
    const a = $('pw1').value, b = $('pw2').value;
    if (a !== b) throw new Error('passphrases do not match');
    S.keypair = await createTabWallet(a); $('pw1').value = $('pw2').value = '';
    addLog('info', `tab wallet created in this browser: ${S.keypair.publicKey.toBase58()}`); showWallet();
  });
  $('btn-import-show').onclick = () => $('import-box').classList.toggle('hidden');
  $('btn-import').onclick = () => guarded($('btn-import'), async () => {
    const a = $('pw1').value, b = $('pw2').value;
    if (a !== b) throw new Error('passphrases do not match');
    S.keypair = await importTabWallet($('import-key').value, a); $('import-key').value = $('pw1').value = $('pw2').value = '';
    addLog('info', `imported key into tab wallet: ${S.keypair.publicKey.toBase58()}`); showWallet();
  });
  $('btn-unlock').onclick = () => guarded($('btn-unlock'), async () => {
    S.keypair = await unlockTabWallet($('pw-unlock').value); $('pw-unlock').value = '';
    addLog('info', 'tab wallet unlocked (key decrypted in this tab only)'); showWallet();
  });
  $('pw-unlock').onkeydown = (e) => { if (e.key === 'Enter') $('btn-unlock').click(); };
  $('btn-forget').onclick = async () => {
    if (!confirm('Delete the encrypted tab wallet from this browser? Withdraw or export first — this cannot be undone.')) return;
    await deleteVault(); S.keypair = null; showWallet();
  };
  $('btn-lock').onclick = () => {
    if (S.rules.some((r) => r.armed)) { alert('Disarm rules first — a locked wallet can\'t trade.'); return; }
    S.keypair = null; $('secret-out').classList.add('hidden'); showWallet();
  };
  $('btn-copy').onclick = () => navigator.clipboard?.writeText(S.keypair.publicKey.toBase58());
  $('btn-export').onclick = () => guarded($('btn-export'), async () => {
    const pw = prompt('Re-enter your passphrase to show the secret key'); if (!pw) return;
    const sk = await exportSecretB58(pw);
    const out = $('secret-out'); out.textContent = `SECRET KEY — anyone with this owns the wallet. Import into Phantom → Add account → Import private key.\n\n${sk}`;
    out.classList.remove('hidden'); setTimeout(() => out.classList.add('hidden'), 60_000);
  });
  $('btn-fund').onclick = () => guarded($('btn-fund'), async () => {
    if (!provider()?.publicKey) S.phantomPk = await connectPhantom();
    const amt = Number($('fund-amt').value); if (!(amt > 0)) throw new Error('enter an amount');
    const sig = await fundFromPhantom(S.keypair.publicKey.toBase58(), amt);
    addLog('info', `funded ${amt} SOL from Phantom`, sig); setTimeout(refreshBalance, 4000);
  });
  $('btn-withdraw').onclick = () => guarded($('btn-withdraw'), async () => {
    let dest = provider()?.publicKey?.toBase58();
    if (!dest) { try { dest = await connectPhantom(); } catch { dest = prompt('Phantom not found. Paste the address to withdraw to:'); } }
    if (!dest) return; new PublicKey(dest);
    if (!confirm(`Send ALL SOL to ${dest}? Sell your tokens first — empty token accounts are closed for their rent.`)) return;
    await withdrawAll({ keypair: S.keypair, dest, log: (m, sig) => addLog('info', m, sig) });
    setTimeout(refreshBalance, 3000);
  });
  $('btn-phantom').onclick = () => guarded($('btn-phantom'), async () => {
    S.phantomPk = await connectPhantom(); $('ph-addr').textContent = S.phantomPk; addLog('info', `Phantom connected: ${S.phantomPk}`); showWallet();
  });
}

function bindLimits() {
  const f = { 'lim-sol': 'maxSolPerTrade', 'lim-hour': 'maxTradesPerHour', 'lim-slip': 'slippagePct', 'lim-prio': 'priorityFeeSol' };
  for (const [id, k] of Object.entries(f)) {
    $(id).value = S.settings[k];
    $(id).onchange = async () => {
      let v = Number($(id).value);
      if (k === 'maxSolPerTrade') v = clampMaxSol(v, S.balance);
      if (k === 'maxTradesPerHour') v = Math.max(1, Math.min(120, Math.round(v) || DEFAULTS.maxTradesPerHour));
      if (k === 'slippagePct') v = Math.max(1, Math.min(50, v || DEFAULTS.slippagePct));
      if (k === 'priorityFeeSol') v = Math.max(0, Math.min(0.01, v || 0));
      S.settings[k] = v; $(id).value = v; await dbPut('kv', { k: 'settings', v: S.settings });
    };
  }
}

// ---------------- feed + stats ----------------
function renderLaunches() {
  $('launches').innerHTML = S.launches.slice(0, 6).map((l) => `<li><span>${esc(l.name)} <b>$${esc(l.symbol)}</b></span><span class="muted">${solUsd() ? '$' + Math.round(l.marketCapSol * solUsd()).toLocaleString() : (l.marketCapSol || 0).toFixed(1) + ' SOL'}</span></li>`).join('') || '<li class="muted">waiting for launches…</li>';
}
let launchesQueued = false;
const feed = new PumpFeed({
  onStatus: (s) => pill('pill-feed', s === 'live' ? 'ok' : s === 'off' ? '' : 'busy', s === 'live' ? 'PumpPortal live' : s),
  onNewToken: (d) => {
    engine.onNewToken(d);
    S.launches.unshift(d); S.launches.length = Math.min(S.launches.length, 20);
    if (!launchesQueued) { launchesQueued = true; setTimeout(() => { launchesQueued = false; renderLaunches(); $('feed-count').textContent = `${feed.counts.create} seen`; }, 500); }
  },
  onMigration: (d) => engine.onMigration(d),
  onTrade: (d) => { engine.onTrade(d); if (engine.positions.has(d.mint)) renderPositions(); },
});

async function loadStats() {
  try {
    const r = await fetch('/api/stats');
    const j = await r.json().catch(() => ({ error: `not deployed (${r.status})` }));
    if (!r.ok) throw new Error(j.error || r.status);
    renderStats(j);
  } catch (e) { renderStats({ error: e.message || 'offline' }); }
}

// ---------------- boot ----------------
async function boot() {
  for (const e of netEntries()) renderNet(e);
  onNet(renderNet);
  initLinks(cfg); renderExamples(); refreshBanners(); onModel(modelState);
  $('btn-parse').onclick = onParse;
  $('rule-text').onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) onParse(); };
  $('chk-confirm').onchange = updateArmBtn;
  $('btn-arm').onclick = onArm;
  $('rules').onclick = onRuleAction;
  $('btn-stop').onclick = onStop;
  $('btn-unstop').onclick = onUnstop;
  $('positions').onclick = (ev) => {
    const m = ev.target?.dataset?.sell; if (!m) return;
    const p = engine.positions.get(m);
    queueIntent({ ruleId: p?.ruleId, side: 'sell', mint: m, symbol: p?.symbol, percent: 100, mcapSol: p?.mcapSol, reason: 'manual sell', exit: true });
  };

  try {
    const s = await dbGet('kv', 'settings'); if (s) S.settings = { ...S.settings, ...s.v };
    const md = await dbGet('kv', 'mode'); if (md) S.mode = md.v;
    // Rules come back DISARMED after a reload: the wallet is locked again, re-arm on purpose.
    S.rules = (await dbAll('rules')).map((r) => ({ ...r, armed: false }));
    for (const r of S.rules) await dbPut('rules', r);
    const logs = await dbAll('log'); for (const e of logs.slice(-150)) renderLogEntry(e, true);
    dbTrimLog();
  } catch (e) { addLog('error', 'IndexedDB unavailable: ' + e.message); }
  bindLimits(); bindWallet(); syncEngine(); renderRules(); renderPositions(); renderLaunches();
  addLog('info', 'ENCLAVE loaded. Rules restored disarmed — unlock and re-arm to trade.');

  initRpc(cfg).then(() => { pill('pill-rpc', 'ok', rpcLabel()); showWallet(); }).catch((e) => pill('pill-rpc', 'bad', e.message));
  const price = async () => { const p = await refreshSolUsd(); pill('pill-sol', p.usd ? 'ok' : 'bad', p.usd ? `$${p.usd.toFixed(2)} · ${p.src}` : 'unavailable'); };
  price(); setInterval(price, 60_000);
  feed.connect();
  loadStats(); setInterval(loadStats, 60_000);
  setInterval(() => { engine.tick(); feed.setMints(engine.wantedMints()); }, 1000);
  setInterval(() => { if (walletReady()) refreshBalance(); }, 20_000);
  loadModel(cfg, onModel);
}
boot();
