// SPDX-License-Identifier: MIT
import { keccak256 } from 'viem';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { deriveKeys, normalizedInputs } from '../src/keys.mjs';

const fromHex = (value) => Buffer.from(value.slice(2), 'hex');

test('the entry form preserves Unicode email salts and disables keyboard autocorrection', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const salt = html.match(/<input id="email"[^>]*>/)[0];
  const pass = html.match(/<input id="passphrase"[^>]*>/)[0];
  assert.match(salt, /type="text"/);
  assert.match(salt, /inputmode="email"/);
  for (const field of [salt, pass]) {
    assert.match(field, /autocorrect="off"/);
    assert.match(field, /autocapitalize="none"/);
    assert.match(field, /spellcheck="false"/);
  }
});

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

test('guides recovery with unchanged inputs when the browser rejects an unassigned character', () => {
  // Noncharacters remain unassigned across Unicode versions.
  for (const inputs of [['abc\uFFFF', ''], ['abc', 'salt\u{10FFFF}']]) {
    assert.throws(() => normalizedInputs(...inputs), {
      name: 'TypeError',
      message: /recover your vault, keep your passphrase and email salt unchanged.*browser version and BrainPQ client you used to create it/,
    });
  }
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
  assert.equal(keccak256(mlKey), '0xb0796ce2b1f52b0b5a799008c893ebca054b3bce8c8ccc2e421809556ccd6899');
  assert.equal(mlKeyHash, '0x60d12744f563eaae46909b8c76e07418a89477d246ea5316ac44db8548f72845');
  const message = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
  const digest = '0x' + message.toString('hex');
  const signingStages = [];
  const onStage = (stage) => signingStages.push(stage);
  assert.throws(() => session.sign('0x01', onStage), /32-byte/);
  const { slhSignature, mlSignature } = session.sign(digest, onStage);
  assert.deepEqual(signingStages, ['slh', 'ml']);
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
