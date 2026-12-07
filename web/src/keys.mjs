// SPDX-License-Identifier: BUSL-1.1
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { argon2id } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

const utf8 = new TextEncoder();
const hex = (bytes) => '0x' + bytesToHex(bytes);

export function normalizedInputs(passphrase, email = '') {
  for (const value of [passphrase, email]) {
    if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value)) {
      throw new TypeError('Use valid Unicode text for the passphrase and email salt.');
    }
  }
  if (!passphrase.length) throw new Error('Enter a passphrase.');
  return { passphrase: passphrase.normalize('NFKC'), email: email.normalize('NFKC').trim() };
}

function makeKeyPair(root, hkdfSalt, scheme, label) {
  const seed = hkdf(sha256, root, hkdfSalt, utf8.encode(label), scheme.lengths.seed);
  try {
    return scheme.keygen(seed);
  } finally {
    seed.fill(0);
  }
}

function signingSession(slh, ml) {
  const publicKeys = {
    slhKey: hex(slh.publicKey),
    mlKey: hex(ml.publicKey),
    slhKeyHash: hex(keccak_256(slh.publicKey)),
    mlKeyHash: hex(keccak_256(ml.publicKey)),
  };
  return {
    publicKeys,
    sign(digest) {
      if (!slh || !ml) throw new Error('Derive the signing keys first.');
      if (typeof digest !== 'string' || !/^0x[\da-fA-F]{64}$/.test(digest)) {
        throw new TypeError('Expected a 32-byte withdrawal digest.');
      }
      const message = hexToBytes(digest.slice(2));
      return {
        slhSignature: hex(slh_dsa_sha2_128s.sign(message, slh.secretKey)),
        mlSignature: hex(ml_dsa44.sign(message, ml.secretKey)),
      };
    },
    clear() {
      slh?.secretKey.fill(0);
      ml?.secretKey.fill(0);
      slh = ml = null;
    },
  };
}

export async function deriveKeys(passphrase, email = '', progress = () => {}, profile = 'v2') {
  if (profile !== 'v1' && profile !== 'v2') throw new Error('Unknown recovery profile.');
  const inputs = normalizedInputs(passphrase, email);
  const password = utf8.encode(inputs.passphrase);
  const prefix = 'BrainPQ/' + profile;
  const hkdfSalt = utf8.encode(prefix + '/keys');
  const salt = utf8.encode(prefix + '/scrypt\0' + inputs.email);
  let stretched, root, slh, ml;
  // Report completed work from the KDFs, once per percentage point.
  function report(stage) {
    let last = -1;
    return (fraction) => {
      const percent = Math.floor(fraction * 100);
      if (percent !== last) {
        last = percent;
        progress(stage, fraction);
      }
    };
  }
  try {
    stretched = await scryptAsync(password, salt, {
      N: 2 ** 17,
      r: 8,
      p: 1,
      dkLen: 32,
      maxmem: 129 * 1024 * 1024,
      onProgress: report('scrypt'),
    });
    root = stretched;
    if (profile === 'v2') {
      progress('argon2id', 0);
      try {
        root = argon2id(stretched, utf8.encode(prefix + '/argon2id\0' + inputs.email), {
          m: 524288,
          t: 16,
          p: 1,
          version: 0x13,
          dkLen: 32,
          onProgress: report('argon2id'),
        });
      } catch (error) {
        if (error instanceof RangeError)
          throw new Error(
            'This device could not allocate 512 MiB for Argon2id. Close other tabs or use a device with more memory.',
          );
        throw error;
      }
    }
    progress('slh', 0);
    slh = makeKeyPair(root, hkdfSalt, slh_dsa_sha2_128s, 'SLH-DSA-SHA2-128s');
    progress('ml', 0);
    ml = makeKeyPair(root, hkdfSalt, ml_dsa44, 'ML-DSA-44');
    return signingSession(slh, ml);
  } catch (error) {
    slh?.secretKey.fill(0);
    ml?.secretKey.fill(0);
    throw error;
  } finally {
    root?.fill(0);
    stretched?.fill(0);
    password.fill(0);
    salt.fill(0);
  }
}
