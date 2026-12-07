# BrainPQ key derivation v1

This profile defines how BrainPQ recovers the same two signing keys from remembered text. Both keys depend on the same inputs. The cost of guessing those inputs depends on how the user chose them.

| Input | Encoding |
| --- | --- |
| Passphrase | Nonempty Unicode text. Normalize to NFKC, preserve case and whitespace, then encode as UTF-8. |
| Optional email salt | Default to an empty string. Normalize to NFKC, trim leading and trailing ECMAScript whitespace, preserve case and internal spacing, then encode as UTF-8. |

Reject strings with unpaired UTF-16 surrogates. Preserve email tags and periods. No provider-specific transformations apply. The private-email switch only affects the estimate displayed on screen. Key derivation uses the supplied email in either switch position.

## Procedure

1. Use the normalized passphrase bytes as the scrypt password. The salt is the ASCII bytes of `BrainPQ/v1/scrypt`, one zero byte, then the normalized email bytes.
2. Run scrypt with `N = 131072`, `r = 8`, `p = 1` and a 32-byte output. Its principal working array occupies 128 MiB.
3. Use the 32-byte output as the input keying material for HKDF-SHA-256, with the ASCII salt `BrainPQ/v1/keys`. Expand twice with the following exact ASCII info labels.

| Info | Output | Use |
| --- | --- | --- |
| `SLH-DSA-SHA2-128s` | 48 bytes | The three 16-byte values SK.seed, SK.prf and PK.seed in FIPS 205 key generation, in that order |
| `ML-DSA-44` | 32 bytes | The seed ξ in FIPS 204 key generation |

The vault stores the Ethereum Keccak-256 digest of each raw public key. Both schemes sign the same raw 32-byte EIP-712 withdrawal digest in pure mode with the empty context; each signing operation uses fresh randomness. The derivation format is independent of the web client's release number.

## Public test vector

These are public test inputs; anyone can reproduce their signatures.

```text
Passphrase       BrainPQ public recovery example
Email            vector@example.invalid
scrypt output    5ccc55469164a078f693f48bb92023b4ac6e6c71f146cbd8b08f5c20481dfb2e
SLH public key   c77f2fe9db7b7363fbc83e422650e08b37c31ea02e85b81032f59bcbded80813
SLH commitment   35667812c60f927627de6281a48e970f334126caa09f4eee89be670e0230d0e0
ML commitment    fcfcd6742d6cc736a45a8c56ec083355c2d5fbe954d30f44284aaede2d8ca592
```

The checked-in test derives both commitments and verifies signatures using Node's OpenSSL implementation. Both raw public keys were also reproduced independently with the OpenSSL 3.6.2 key generator using the HKDF seeds.
