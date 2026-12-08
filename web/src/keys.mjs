// SPDX-License-Identifier: MIT
import { mlKeyCommitment } from './prepared-ml-key.mjs';
import { ARGON2ID, ARGON2ID_MIB, SCRYPT, SCRYPT_MIB } from './recovery-profile.mjs';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { argon2id } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

const utf8 = new TextEncoder();
const hkdfSalt = utf8.encode('BrainPQ/v3/keys');
const hex = (bytes) => '0x' + bytesToHex(bytes);

export function normalizedInputs(passphrase, email = '') {
  for (const value of [passphrase, email]) {
    if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value)) {
      throw new TypeError('Use valid Unicode text for the passphrase and email salt.');
    }
    // NFKC is stable only for characters this browser knows. One assigned later could gain a
    // mapping, and the same input would then recover different keys in a newer browser.
    if (/\p{Cn}/u.test(value)) {
      throw new TypeError(
        'This browser does not recognize a character. To recover your vault, keep your passphrase and email salt unchanged and use the browser version and BrainPQ client you used to create it. For a new vault, choose a different character.',
      );
    }
  }
  if (!passphrase.length) throw new Error('Enter a passphrase.');
  return { passphrase: passphrase.normalize('NFKC'), email: email.normalize('NFKC').trim() };
}

function makeKeyPair(root, scheme, label) {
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
    mlKeyHash: mlKeyCommitment(hex(ml.publicKey)),
  };
  return {
    publicKeys,
    sign(digest, onStage) {
      if (!slh || !ml) throw new Error('Derive the signing keys first.');
      if (typeof digest !== 'string' || !/^0x[\da-fA-F]{64}$/.test(digest)) {
        throw new TypeError('Expected a 32-byte withdrawal digest.');
      }
      const message = hexToBytes(digest.slice(2));
      onStage?.('slh');
      const slhSignature = hex(slh_dsa_sha2_128s.sign(message, slh.secretKey));
      onStage?.('ml');
      const mlSignature = hex(ml_dsa44.sign(message, ml.secretKey));
      return { slhSignature, mlSignature };
    },
    clear() {
      slh?.secretKey.fill(0);
      ml?.secretKey.fill(0);
      slh = ml = null;
    },
  };
}

export async function deriveKeys(passphrase, email = '', progress = () => {}) {
  const inputs = normalizedInputs(passphrase, email);
  const password = utf8.encode(inputs.passphrase);
  const salt = utf8.encode('BrainPQ/v3/scrypt\0' + inputs.email);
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
      ...SCRYPT,
      dkLen: 32,
      maxmem: (SCRYPT_MIB + 1) * 1024 ** 2,
      onProgress: report('scrypt'),
    });
    progress('argon2id', 0);
    root = argon2id(stretched, utf8.encode('BrainPQ/v3/argon2id\0' + inputs.email), {
      ...ARGON2ID,
      version: 0x13,
      dkLen: 32,
      onProgress: report('argon2id'),
    });
    progress('slh', 0);
    slh = makeKeyPair(root, slh_dsa_sha2_128s, 'SLH-DSA-SHA2-128s');
    progress('ml', 0);
    ml = makeKeyPair(root, ml_dsa44, 'ML-DSA-44');
    return signingSession(slh, ml);
  } catch (error) {
    slh?.secretKey.fill(0);
    ml?.secretKey.fill(0);
    if (!root && error instanceof RangeError) {
      const step = stretched ? `${ARGON2ID_MIB} MiB for Argon2id` : `${SCRYPT_MIB} MiB for scrypt`;
      throw new Error(`This device could not allocate ${step}. Close other tabs or use a device with more memory.`, { cause: error });
    }
    throw error;
  } finally {
    root?.fill(0);
    stretched?.fill(0);
    password.fill(0);
    salt.fill(0);
  }
}
