# BrainPQ key derivation

New vaults use v2. Select **Recover an original scrypt-only vault** for a vault created with v1, including when signing a transfer offline. The two profiles produce different keys and addresses. Existing vaults retain their immutable keys and their original guessing cost. Both profiles accept the same inputs.

| Input | Encoding |
| --- | --- |
| Passphrase | Nonempty Unicode text. Normalize to NFKC, preserve case and whitespace, then encode as UTF-8. |
| Optional email salt | Default to an empty string. Normalize to NFKC, trim leading and trailing ECMAScript whitespace, preserve case and internal spacing, then encode as UTF-8. |

Reject strings with unpaired UTF-16 surrogates. Preserve email tags and periods. No provider-specific transformations apply. The private-email switch only affects the estimate displayed on screen. Key derivation uses the supplied email in either switch position.

## Procedure

1. Use the normalized passphrase bytes as the scrypt password. For version `V` (the literal `v1` or `v2`), concatenate the ASCII prefix `BrainPQ/V/scrypt`, one zero byte, and the normalized email bytes for the salt.
2. Run scrypt with `N = 131072`, `r = 8`, `p = 1` and a 32-byte output. Its principal working array occupies 128 MiB.
3. For v2, use **all 32 raw scrypt output bytes** as the Argon2id password. Concatenate `BrainPQ/v2/argon2id`, one zero byte and the normalized email bytes for its salt. Use version 19, 524288 KiB of memory, 16 passes, one lane, and a 32-byte output, with empty secret and associated data. For v1, skip this step.
4. Use the final 32-byte output as the input keying material for HKDF-SHA-256, with the ASCII salt `BrainPQ/V/keys`. Expand twice with the following exact ASCII info labels.

| Info | Output | Use |
| --- | --- | --- |
| `SLH-DSA-SHA2-128s` | 48 bytes | The three 16-byte values SK.seed, SK.prf and PK.seed in FIPS 205 key generation, in that order |
| `ML-DSA-44` | 32 bytes | The seed ξ in FIPS 204 key generation |

The vault stores the Ethereum Keccak-256 digest of each raw public key. Both schemes sign the same raw 32-byte EIP-712 withdrawal digest in pure mode with the empty context; each signing operation uses fresh randomness. The derivation format is independent of the web client's release number.

## Public test vectors

Both profiles use the same public test inputs below. Anyone can reproduce their signatures.

```text
Passphrase       BrainPQ public recovery example
Email            vector@example.invalid

v2
scrypt output    ee16c499b54c3844b5dd6388a56bc79304cd4c49ff20131f70d774c499081372
Argon2id output  8a0e86618207fded7a5a549b8135ea0bafc2e8aff85f438333d146fa769a1c28
SLH commitment   4df1a6e8151825bc1f8cc067020ca6dd401906c0d10c457587c044145dda9f26
ML commitment    cdb7d32147bef69c30c01d6404936b82af9189de62ac82eaac67d119c69a8d8d

v1
scrypt output    5ccc55469164a078f693f48bb92023b4ac6e6c71f146cbd8b08f5c20481dfb2e
SLH public key   c77f2fe9db7b7363fbc83e422650e08b37c31ea02e85b81032f59bcbded80813
SLH commitment   35667812c60f927627de6281a48e970f334126caa09f4eee89be670e0230d0e0
ML commitment    fcfcd6742d6cc736a45a8c56ec083355c2d5fbe954d30f44284aaede2d8ca592
```

The v2 stretching vector was independently reproduced with Node's native scrypt and Argon2id. Tests reproduce both profiles and verify the two resulting signatures with OpenSSL. Actual time depends on the device and implementation.
