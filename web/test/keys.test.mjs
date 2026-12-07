// SPDX-License-Identifier: BUSL-1.1
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { deriveKeys, normalizedInputs } from '../src/keys.mjs';

const fromHex = (value) => Buffer.from(value.slice(2), 'hex');

test('v1 preserves passphrase whitespace and email case, trims salt, and normalizes Unicode', () => {
  assert.deepEqual(normalizedInputs('  Cafe\u0301🔐 ', '  Example@ＴＥＳＴ.invalid  '), {
    passphrase: '  Café🔐 ',
    email: 'Example@TEST.invalid',
  });
  assert.equal(normalizedInputs('x').email, '');
  assert.throws(() => normalizedInputs('', ''), /passphrase/);
  assert.throws(() => normalizedInputs('abc\uD800', ''), /Unicode/);
  assert.throws(() => normalizedInputs('abc', '\uDC00'), /Unicode/);
});

for (const [profile, expectedSlh, expectedMl] of [
  [
    'v1',
    '0x35667812c60f927627de6281a48e970f334126caa09f4eee89be670e0230d0e0',
    '0xfcfcd6742d6cc736a45a8c56ec083355c2d5fbe954d30f44284aaede2d8ca592',
  ],
  [
    'v2',
    '0x4df1a6e8151825bc1f8cc067020ca6dd401906c0d10c457587c044145dda9f26',
    '0xcdb7d32147bef69c30c01d6404936b82af9189de62ac82eaac67d119c69a8d8d',
  ],
]) {
  test(
    profile + ' public recovery vector signs raw digest bytes in both pure FIPS schemes',
    async () => {
      const stages = new Map();
      const session = await deriveKeys(
        'BrainPQ public recovery example',
        'vector@example.invalid',
        (stage, fraction) => stages.set(stage, fraction),
        profile === 'v1' ? 'v1' : undefined,
      );
      assert.equal(stages.get('argon2id'), profile === 'v2' ? 1 : undefined);
      const { slhKeyHash, mlKeyHash, slhKey, mlKey } = session.publicKeys;
      assert.equal(slhKeyHash, expectedSlh);
      assert.equal(mlKeyHash, expectedMl);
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
    },
  );
}
