// Network proof panel source. Wraps fetch + WebSocket (+XHR) and watches the
// browser's own resource timeline, so every request the page makes is listed.
// Also a canary: any outgoing request containing the tab wallet's secret is BLOCKED.
const entries = [];
const listeners = new Set();
let canary = () => [];
const MAX = 400;

export const HOST_ROLES = [
  [/^pumpportal\.fun$/, 'live data + unsigned tx builder'],
  [/(^|\.)helius-rpc\.com$|^api\.mainnet-beta\.solana\.com$/, 'Solana RPC'],
  [/^lite-api\.jup\.ag$|^api\.coingecko\.com$/, 'SOL price'],
  [/(^|\.)huggingface\.co$|(^|\.)hf\.co$/, 'model weights (public)'],
  [/^raw\.githubusercontent\.com$/, 'model GPU kernels (public)'],
];

export function roleFor(host) {
  if (host === location.host) return 'this site (static files, /api/rpc, /api/stats)';
  for (const [re, label] of HOST_ROLES) if (re.test(host)) return label;
  return null;
}

export function setSecretCanary(fn) { canary = fn; }
export function onNet(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function netEntries() { return entries; }

export function record(e) {
  const entry = { t: Date.now(), ...e };
  try { const u = new URL(e.url, location.href); entry.host = u.host; entry.path = u.pathname; } catch { entry.host = '?'; entry.path = e.url; }
  entry.role = roleFor(entry.host);
  entries.push(entry);
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
  for (const fn of listeners) { try { fn(entry); } catch {} }
}

function bytesContain(hay, needle) {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** true if the payload contains the secret in any common encoding */
export function leaksSecret(payload) {
  const secrets = canary();
  if (!secrets.length || payload == null) return false;
  if (typeof payload === 'string') return secrets.some((s) => typeof s === 'string' && s.length > 20 && payload.includes(s));
  let u8 = null;
  if (payload instanceof ArrayBuffer) u8 = new Uint8Array(payload);
  else if (ArrayBuffer.isView(payload)) u8 = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  if (!u8) return false;
  return secrets.some((s) => s instanceof Uint8Array && bytesContain(u8, s));
}

function describeBody(url, body) {
  if (typeof body !== 'string') return body ? `${body.byteLength ?? body.size ?? '?'} bytes` : '';
  try {
    const j = JSON.parse(body);
    if (j?.jsonrpc) {
      const ms = (Array.isArray(j) ? j : [j]).map((x) => x.method);
      return ms.join(',') + (ms.includes('sendTransaction') ? ' (signed tx only)' : '');
    }
    if (j?.action && j?.mint) return `${j.action} ${String(j.mint).slice(0, 6)}… (public key only)`;
    if (j?.method) return j.method;
  } catch {}
  return `${body.length} chars`;
}

let installed = false;
export function installNetlog() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init = {}) {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    const body = init?.body;
    if (leaksSecret(url) || leaksSecret(body)) {
      record({ kind: 'BLOCKED', method: init?.method || 'GET', url, note: 'request contained the wallet secret — blocked' });
      return Promise.reject(new Error('ENCLAVE canary: blocked a request containing the wallet secret'));
    }
    record({ kind: 'fetch', method: (init?.method || (typeof input !== 'string' && input?.method) || 'GET').toUpperCase(), url, note: describeBody(url, body) });
    return nativeFetch(input, init);
  };

  const NativeWS = window.WebSocket;
  class LoggedWebSocket extends NativeWS {
    constructor(url, protocols) {
      super(url, protocols);
      record({ kind: 'ws', method: 'OPEN', url: String(url), note: 'websocket' });
      this._u = String(url);
    }
    send(data) {
      if (leaksSecret(data)) { record({ kind: 'BLOCKED', method: 'WS', url: this._u, note: 'ws message contained the wallet secret — blocked' }); return; }
      let note = '';
      try { const j = JSON.parse(data); note = j.method + (j.keys ? ` ×${j.keys.length}` : ''); } catch { note = 'message'; }
      record({ kind: 'ws', method: 'SEND', url: this._u, note });
      super.send(data);
    }
  }
  window.WebSocket = LoggedWebSocket;

  const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) { this._m = m; this._u = String(u); return XO.call(this, m, u, ...rest); };
  XMLHttpRequest.prototype.send = function (b) {
    if (leaksSecret(this._u) || leaksSecret(b)) { record({ kind: 'BLOCKED', method: this._m, url: this._u, note: 'blocked' }); this.abort(); return; }
    record({ kind: 'xhr', method: this._m, url: this._u, note: describeBody(this._u, b) });
    return XS.call(this, b);
  };

  // Independent cross-check: everything the browser itself loaded (scripts, wasm, css, images...).
  try {
    const po = new PerformanceObserver((list) => {
      for (const r of list.getEntries()) {
        if (r.initiatorType === 'fetch' || r.initiatorType === 'xmlhttprequest') continue; // already logged by the wrappers
        record({ kind: 'load', method: r.initiatorType || 'load', url: r.name, note: 'browser resource' });
      }
    });
    po.observe({ type: 'resource', buffered: true });
  } catch {}
}

installNetlog();
