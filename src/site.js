// Site layer: $ENCLAVE links, network counters, on-chain counter rendering. No product logic here.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------- links from window.ENCLAVE_CFG (hidden when empty) ----------------
export function initLinks(cfg) {
  for (const n of document.querySelectorAll('[data-link]')) {
    const k = n.dataset.link;
    const v = String(cfg[k] || '').trim();
    n.hidden = true;
    if (!v) continue;
    if (k === 'CA') {
      const out = n.querySelector('.ca-v');
      const label = `${v.slice(0, 4)}…${v.slice(-4)}`;
      out.textContent = label;
      n.title = `Copy ${v}`;
      n.onclick = async () => {
        try { await navigator.clipboard.writeText(v); out.textContent = 'copied'; } catch { out.textContent = v; }
        setTimeout(() => { out.textContent = label; }, 1400);
      };
    } else {
      if (!/^https:\/\//i.test(v)) continue;
      n.href = v;
    }
    n.hidden = false;
  }
  const host = $('dev-host');
  if (host && location.host) host.textContent = location.host;
}

// ---------------- network counters ----------------
const NC = { req: 0, blocked: 0, hosts: new Set() };
let ncQueued = false;
export function countNet(e) {
  NC.req++; NC.hosts.add(e.host);
  if (e.kind === 'BLOCKED') NC.blocked++;
  if (ncQueued) return; ncQueued = true;
  requestAnimationFrame(() => {
    ncQueued = false;
    $('nc-req').textContent = NC.req.toLocaleString();
    $('nc-host').textContent = NC.hosts.size;
    $('nc-block').textContent = NC.blocked;
    $('nc-block').parentElement.classList.toggle('hit', NC.blocked > 0);
  });
}

// ---------------- on-chain counter ----------------
const fmt = (n, d) => Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const ago = (sec) => {
  const s = Math.max(0, Math.round(Date.now() / 1000 - sec));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
};

export function renderStats(j) {
  const box = $('stats');
  box.setAttribute('aria-busy', 'false');
  const note = $('stats-note');
  const last = $('stats-last');
  if (!j || j.error) {
    box.classList.add('off');
    box.querySelectorAll('.fig').forEach((b) => { b.classList.remove('sk'); b.textContent = '—'; });
    note.textContent = 'Offline right now. The counter fills in as soon as /api/stats answers from the fee wallet.';
    note.title = j?.error ? String(j.error) : '';
    last.hidden = true;
    return;
  }
  box.classList.remove('off');
  const vals = [Number(j.trades || 0).toLocaleString('en-US'), fmt(j.volume_sol || 0, 2), fmt(j.fees_sol || 0, 3)];
  box.querySelectorAll('.fig').forEach((b, i) => { b.classList.remove('sk'); b.textContent = vals[i]; });
  const upd = j.updated ? new Date(j.updated * 1000) : null;
  note.title = '';
  note.innerHTML = `Fee-wallet inflows on Solana${j.wallet ? ` · <a href="https://solscan.io/account/${esc(j.wallet)}" target="_blank" rel="noopener">${esc(j.wallet.slice(0, 4))}…${esc(j.wallet.slice(-4))}</a>` : ''}${upd && !isNaN(upd) ? ` · updated ${esc(upd.toTimeString().slice(0, 5))}` : ''}`;
  const rows = Array.isArray(j.last_trades) ? j.last_trades.slice(0, 5) : [];
  last.hidden = !rows.length;
  last.innerHTML = rows.map((r) => `<li><span class="muted">${r.time ? esc(ago(r.time)) : ''}</span><span>+${esc(fmt(r.sol || 0, 4))} SOL</span><a href="https://solscan.io/tx/${esc(r.sig)}" target="_blank" rel="noopener">${esc(String(r.sig || '').slice(0, 8))}…</a></li>`).join('');
}
