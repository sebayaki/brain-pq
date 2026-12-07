// SPDX-License-Identifier: BUSL-1.1
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { deriveKeys, normalizedInputs } from '../src/keys.mjs';

const fromHex = (value) => Buffer.from(value.slice(2), 'hex');

test('preserves passphrase whitespace and email case, trims salt, and normalizes Unicode', () => {
  assert.deepEqual(normalizedInputs('  Cafe\u0301🔐 ', '  Example@ＴＥＳＴ.invalid  '), {
    passphrase: '  Café🔐 ',
    email: 'Example@TEST.invalid',
  });
  assert.equal(normalizedInputs('x').email, '');
  assert.throws(() => normalizedInputs('', ''), /passphrase/);
  assert.throws(() => normalizedInputs('abc\uD800', ''), /Unicode/);
  assert.throws(() => normalizedInputs('abc', '\uDC00'), /Unicode/);
});

test('collects the email salt in a plain text field that browsers leave as typed', async () => {
  // Chromium rewrites an internationalized domain in a type="email" field to lowercase Punycode.
  const page = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /<input id="email"[^>]* type="text"/);
});

test('public recovery vector signs raw digest bytes in both pure FIPS schemes', async () => {
  const stages = new Map();
  const session = await deriveKeys(
    'BrainPQ public recovery example',
    'vector@example.invalid',
    (stage, fraction) => stages.set(stage, fraction),
  );
  assert.deepEqual([...stages.keys()], ['scrypt', 'argon2id', 'slh', 'ml']);
  assert.equal(stages.get('scrypt'), 1);
  assert.equal(stages.get('argon2id'), 1);
  const { slhKeyHash, mlKeyHash, slhKey, mlKey } = session.publicKeys;
  assert.equal(slhKeyHash, '0xcef18f67f6ffcef1c33800a4ac73a750fba8080b6a856b0926f3dc7f1c430a26');
  assert.equal(mlKeyHash, '0xb0796ce2b1f52b0b5a799008c893ebca054b3bce8c8ccc2e421809556ccd6899');
  const message = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
  const digest = '0x' + message.toString('hex');
  assert.throws(() => session.sign('0x01'), /32-byte/);
  const { slhSignature, mlSignature } = session.sign(digest);
  // SubjectPublicKeyInfo headers for the NIST SLH-DSA-SHA2-128s and ML-DSA-44 OIDs.
  // Node/OpenSSL verifies independently of the browser implementation.
  for (const [header, raw, signature, length] of [
    ['3030300b0609608648016503040314032100', slhKey, slhSignature, 7856],
    ['30820532300b06096086480165030403110382052100', mlKey, mlSignature, 2420],
  ]) {
    const key = createPublicKey({
      key: Buffer.concat([Buffer.from(header, 'hex'), fromHex(raw)]),
      format: 'der',
      type: 'spki',
    });
    const sig = fromHex(signature);
    assert.equal(sig.length, length);
    assert.ok(verify(null, message, key, sig));
    assert.equal(verify(null, Buffer.alloc(32, 255), key, sig), false);
  }
  session.clear();
  assert.throws(() => session.sign(digest), /Derive/);
});
