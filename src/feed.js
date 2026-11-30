// PumpPortal live data, straight from the browser. One connection (their rule).
export class PumpFeed {
  constructor({ url = 'wss://pumpportal.fun/api/data', onNewToken, onMigration, onTrade, onStatus }) {
    Object.assign(this, { url, onNewToken, onMigration, onTrade, onStatus });
    this.mints = new Set(); this.ws = null; this.backoff = 1000; this.closed = false; this.counts = { create: 0, trade: 0, migrate: 0 };
  }
  connect() {
    this.closed = false;
    this.onStatus?.('connecting');
    let ws;
    try { ws = new WebSocket(this.url); } catch (e) { this.onStatus?.('error'); return this.retry(); }
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = 1000; this.onStatus?.('live');
      this.sendJ({ method: 'subscribeNewToken' });
      this.sendJ({ method: 'subscribeMigration' });
      if (this.mints.size) this.sendJ({ method: 'subscribeTokenTrade', keys: [...this.mints] });
    };
    ws.onmessage = (m) => {
      let d; try { d = JSON.parse(m.data); } catch { return; }
      if (!d || d.message || d.errors) return;
      if (d.txType === 'create') { this.counts.create++; this.onNewToken?.(d); }
      else if (d.txType === 'buy' || d.txType === 'sell') { this.counts.trade++; this.onTrade?.(d); }
      else if (d.txType === 'migrate' || d.txType === 'migration' || (d.mint && d.pool && !d.txType)) { this.counts.migrate++; this.onMigration?.(d); }
    };
    ws.onclose = () => { this.onStatus?.('reconnecting'); if (!this.closed) this.retry(); };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }
  retry() { setTimeout(() => !this.closed && this.connect(), this.backoff); this.backoff = Math.min(this.backoff * 2, 30_000); }
  sendJ(o) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(o)); }
  /** Diff-subscribe to token trades for the given mints. */
  setMints(next) {
    const add = [...next].filter((m) => !this.mints.has(m));
    const del = [...this.mints].filter((m) => !next.has(m));
    this.mints = new Set(next);
    if (add.length) this.sendJ({ method: 'subscribeTokenTrade', keys: add });
    if (del.length) this.sendJ({ method: 'unsubscribeTokenTrade', keys: del });
  }
  close() { this.closed = true; try { this.ws?.close(); } catch {} this.onStatus?.('off'); }
}
