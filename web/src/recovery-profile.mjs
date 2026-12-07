// SPDX-License-Identifier: BUSL-1.1
export const SCRYPT = { N: 2 ** 19, r: 8, p: 2 };
export const ARGON2ID = { m: 352 * 1024, t: 8, p: 1 };
export const SCRYPT_MIB = (128 * SCRYPT.r * SCRYPT.N) / 1024 ** 2;
export const ARGON2ID_MIB = ARGON2ID.m / 1024;
