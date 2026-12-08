// SPDX-License-Identifier: BUSL-1.1
import { shake256 } from '@noble/hashes/sha3.js';
import { genCrystals, XOF128 } from '@noble/post-quantum/_crystals.js';
import { hexToBytes, keccak256 } from 'viem';

const Q = 8380417;
const { NTT, bitsCoder } = genCrystals({
  N: 256, Q, F: 8347681, ROOT_OF_UNITY: 1753, brvBits: 8, isKyber: false,
  newPoly: (n) => new Int32Array(n),
});
const t1 = bitsCoder(10, { encode: (v) => v, decode: (v) => v << 13 });

// Every EVM word contains eight uint32 lanes, least significant lane first.
function writePolynomial(view, offset, coefficients) {
  for (let i = 0; i < 256; i++) {
    view.setUint32(offset + 4 * (i ^ 7), coefficients[i], false);
  }
}

function sampleMatrixPolynomial(nextBlock) {
  const coefficients = new Uint32Array(256);
  let count = 0;
  while (count < coefficients.length) {
    const bytes = nextBlock();
    for (let i = 0; i < bytes.length && count < coefficients.length; i += 3) {
      const value = bytes[i] | (bytes[i + 1] << 8) | ((bytes[i + 2] & 127) << 16);
      if (value < Q) coefficients[count++] = value;
    }
  }
  return coefficients;
}

export function prepareMLKey(rawHex) {
  const raw = hexToBytes(rawHex);
  if (raw.length !== 1312) throw new Error('Expected a 1,312-byte ML-DSA-44 public key.');
  const prepared = new Uint8Array(20544);
  prepared.set(shake256(raw, { dkLen: 64 }));
  const view = new DataView(prepared.buffer);
  const matrix = XOF128(raw.subarray(0, 32));
  let largeCoefficients = 0;
  for (let row = 0; row < 4; row++) {
    const start = 32 + 320 * row;
    const lifted = t1.decode(raw.subarray(start, start + 320));
    for (const value of lifted) {
      if (value > 95232 && value < Q - 95232) largeCoefficients++;
    }
    writePolynomial(view, 64 + 1024 * row, NTT.encode(lifted));
    for (let col = 0; col < 4; col++) {
      const coefficients = sampleMatrixPolynomial(matrix.get(col, row));
      writePolynomial(view, 4160 + 1024 * (4 * row + col), coefficients);
    }
  }
  matrix.clean();
  if (largeCoefficients < 512) throw new Error('The ML-DSA public key failed the registration check.');
  return prepared;
}

export const mlKeyCommitment = (rawHex) => keccak256(prepareMLKey(rawHex));
