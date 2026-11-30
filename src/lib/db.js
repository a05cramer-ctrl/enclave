// Tiny promisified IndexedDB key-value store. Stores: vault, rules, log, kv.
const DB_NAME = 'enclave';
const VERSION = 1;
const STORES = { vault: { keyPath: 'id' }, rules: { keyPath: 'id' }, log: { keyPath: 'id', autoIncrement: true }, kv: { keyPath: 'k' } };

let dbp = null;
export function openDb(idb = globalThis.indexedDB) {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, o] of Object.entries(STORES)) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, o);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
export function _resetDbForTests() { dbp = null; }

const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
async function tx(store, mode, fn) {
  const db = await openDb();
  const t = db.transaction(store, mode);
  const r = await fn(t.objectStore(store));
  await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  return r;
}
export const dbGet = (store, key) => tx(store, 'readonly', (s) => wrap(s.get(key)));
export const dbPut = (store, val) => tx(store, 'readwrite', (s) => wrap(s.put(val)));
export const dbDel = (store, key) => tx(store, 'readwrite', (s) => wrap(s.delete(key)));
export const dbAll = (store) => tx(store, 'readonly', (s) => wrap(s.getAll()));
export const dbClear = (store) => tx(store, 'readwrite', (s) => wrap(s.clear()));
export async function dbTrimLog(max = 2000) {
  const all = await dbAll('log');
  if (all.length <= max) return;
  const drop = all.slice(0, all.length - max);
  await tx('log', 'readwrite', async (s) => { for (const r of drop) s.delete(r.id); });
}
