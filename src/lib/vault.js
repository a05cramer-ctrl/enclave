// Tab wallet: keypair generated in the browser, stored in IndexedDB encrypted with
// AES-GCM-256 under a PBKDF2-SHA256 key derived from the user's passphrase.
// The secret key only exists decrypted in this tab's memory. Nothing here does network I/O.
import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import { dbGet, dbPut, dbDel } from './db.js';

export const PBKDF2_ITERATIONS = 600_000;
const subtle = () => globalThis.crypto.subtle;
const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(passphrase, salt, iterations) {
  const base = await subtle().importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(secretKey, passphrase, iterations = PBKDF2_ITERATIONS) {
  if (typeof passphrase !== 'string' || passphrase.length < 8) throw new Error('passphrase must be at least 8 characters');
  const salt = rand(16), iv = rand(12);
  const key = await deriveKey(passphrase, salt, iterations);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, secretKey));
  return { v: 1, kdf: 'PBKDF2-SHA256', iterations, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

export async function decryptSecret(rec, passphrase) {
  const key = await deriveKey(passphrase, unb64(rec.salt), rec.iterations);
  try {
    return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: unb64(rec.iv) }, key, unb64(rec.ct)));
  } catch { throw new Error('wrong passphrase'); }
}

/** Create a new tab wallet and persist the encrypted record. Returns the Keypair (unlocked). */
export async function createTabWallet(passphrase, iterations) {
  const kp = Keypair.generate();
  const enc = await encryptSecret(kp.secretKey, passphrase, iterations);
  await dbPut('vault', { id: 'tab', pubkey: kp.publicKey.toBase58(), created: Date.now(), ...enc });
  return kp;
}

/** Import an existing base58 secret (64 bytes). */
export async function importTabWallet(secretB58, passphrase, iterations) {
  const sk = bs58.decode(secretB58.trim());
  if (sk.length !== 64) throw new Error('secret key must be 64 bytes base58');
  const kp = Keypair.fromSecretKey(sk);
  const enc = await encryptSecret(kp.secretKey, passphrase, iterations);
  await dbPut('vault', { id: 'tab', pubkey: kp.publicKey.toBase58(), created: Date.now(), ...enc });
  return kp;
}

export const loadVaultRecord = () => dbGet('vault', 'tab');
export const deleteVault = () => dbDel('vault', 'tab');

export async function unlockTabWallet(passphrase) {
  const rec = await loadVaultRecord();
  if (!rec) throw new Error('no tab wallet yet');
  const sk = await decryptSecret(rec, passphrase);
  const kp = Keypair.fromSecretKey(sk);
  if (kp.publicKey.toBase58() !== rec.pubkey) throw new Error('vault corrupted (pubkey mismatch)');
  return kp;
}

/** Export: re-asks the passphrase, returns base58 secret (Phantom "import private key" format). */
export async function exportSecretB58(passphrase) {
  const kp = await unlockTabWallet(passphrase);
  return bs58.encode(kp.secretKey);
}
