import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import { leaksSecret, setSecretCanary } from '../src/netlog.js';

test('canary detects the secret in strings and binary bodies, not in public data', () => {
  const kp = Keypair.generate();
  const sk = kp.secretKey;
  setSecretCanary(() => [bs58.encode(sk), Array.from(sk).join(','), sk, sk.slice(0, 32)]);
  assert.equal(leaksSecret(JSON.stringify({ k: bs58.encode(sk) })), true);
  assert.equal(leaksSecret(`[${Array.from(sk).join(',')}]`), true);
  const buf = new Uint8Array(200); buf.set(sk.slice(0, 32), 50);
  assert.equal(leaksSecret(buf), true);
  assert.equal(leaksSecret(buf.buffer), true);
  assert.equal(leaksSecret(JSON.stringify({ publicKey: kp.publicKey.toBase58(), action: 'buy' })), false);
  const pub = new Uint8Array(100); pub.set(kp.publicKey.toBytes(), 10);
  assert.equal(leaksSecret(pub), false);
  setSecretCanary(() => []);
  assert.equal(leaksSecret(bs58.encode(sk)), false);
});
