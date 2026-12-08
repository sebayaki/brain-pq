// SPDX-License-Identifier: BUSL-1.1
// Writes the reference signatures read by the verifier tests. Keys, messages and signing
// randomness come from one SHAKE256 stream, so a rerun reproduces the committed files.
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { shake256 } from '@noble/hashes/sha3.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';

const stream = shake256.create().update(new TextEncoder().encode('BrainPQ reference signatures'));
const random = (length) => stream.xof(length);

// The headers are the SubjectPublicKeyInfo prefixes for the NIST OIDs, so that Node's OpenSSL
// checks every record independently of noble.
const ML = { scheme: ml_dsa44, seed: 32, entropy: 32, header: '30820532300b06096086480165030403110382052100' };
const SLH = { scheme: slh_dsa_sha2_128s, seed: 48, entropy: 16, header: '3030300b0609608648016503040314032100' };

// Returns public key, 32-byte message and signature for a fresh key, retrying messages until
// the signature has the requested property.
function record({ scheme, seed, entropy, header }, wanted = () => true) {
  const { publicKey, secretKey } = scheme.keygen(random(seed));
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from(header, 'hex'), publicKey]),
    format: 'der',
    type: 'spki',
  });
  for (;;) {
    const message = random(32);
    const signature = scheme.sign(message, secretKey, { extraEntropy: random(entropy) });
    if (!wanted(signature)) continue;
    assert.ok(scheme.verify(signature, message, publicKey));
    assert.ok(verify(null, message, key, signature));
    return Buffer.concat([publicKey, message, signature]);
  }
}

// An ML-DSA-44 signature packs each z coefficient as the 18-bit value GAMMA1 - z after the
// 32-byte challenge and accepts |z| < GAMMA1 - BETA. Its last byte counts the hint positions.
const GAMMA1 = 1 << 17;
const LARGEST_Z = GAMMA1 - 78 - 1;
function zRange(signature) {
  let min = 0;
  let max = 0;
  for (let i = 0; i < 1024; i++) {
    const at = 32 + ((i * 18) >> 3);
    const packed = signature[at] | (signature[at + 1] << 8) | (signature[at + 2] << 16);
    const z = GAMMA1 - ((packed >> ((i * 18) & 7)) & 0x3ffff);
    min = Math.min(min, z);
    max = Math.max(max, z);
  }
  return { min, max };
}

const ml = [
  record(ML),
  record(ML),
  record(ML, (signature) => signature[2419] === 80),
  record(ML, (signature) => zRange(signature).max === LARGEST_Z),
  record(ML, (signature) => zRange(signature).min === -LARGEST_Z),
];
const slh = [record(SLH), record(SLH), record(SLH)];

const fixtures = new URL('../test/fixtures/', import.meta.url);
await writeFile(new URL('mldsa44-reference.bin', fixtures), Buffer.concat(ml));
await writeFile(new URL('slh-sha2-128s-reference.bin', fixtures), Buffer.concat(slh));
