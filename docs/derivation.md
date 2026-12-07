# BrainPQ key derivation

BrainPQ derives both signing keys on the device using a fixed scrypt and Argon2id profile.

| Input | Encoding |
| --- | --- |
| Passphrase | Nonempty Unicode text. Normalize to NFKC, preserve case and whitespace, then encode as UTF-8. |
| Optional email salt | Default to an empty string. Normalize to NFKC, trim leading and trailing ECMAScript whitespace, preserve case and internal spacing, then encode as UTF-8. |

Reject strings with unpaired UTF-16 surrogates. Preserve email tags and periods. No provider-specific transformations apply. The private-email switch only affects the estimate displayed on screen. Key derivation uses the supplied email in either switch position.

Read both inputs exactly as entered. An HTML `type="email"` field is unsuitable for the salt, because Chromium converts an internationalized domain to lowercase Punycode before the page reads the value: `user@bücher.example` becomes `user@xn--bcher-kva.example`. Earlier releases of the web client used such a field. If a vault was created with one in a Chromium-based browser from an email with an internationalized domain, enter the Punycode form to recover it.

## Procedure

1. Use the normalized passphrase bytes as the scrypt password. Concatenate the ASCII prefix `BrainPQ/v3/scrypt`, one zero byte, and the normalized email bytes for the salt.
2. Run scrypt with `N = 524288`, `r = 8`, `p = 2` and a 32-byte output. The client processes the two ROMix blocks sequentially, reusing one 512 MiB working array.
3. Use **all 32 raw scrypt output bytes** as the Argon2id password. Concatenate `BrainPQ/v3/argon2id`, one zero byte and the normalized email bytes for its salt. Use version 19, 360448 KiB (352 MiB) of memory, eight passes, one lane, and a 32-byte output, with empty secret and associated data.
4. Use the final 32-byte output as the input keying material for HKDF-SHA-256, with the ASCII salt `BrainPQ/v3/keys`. Expand twice with the following exact ASCII info labels.

| Info | Output | Use |
| --- | --- | --- |
| `SLH-DSA-SHA2-128s` | 48 bytes | The three 16-byte values SK.seed, SK.prf and PK.seed in FIPS 205 key generation, in that order |
| `ML-DSA-44` | 32 bytes | The seed ξ in FIPS 204 key generation |

The vault stores the Ethereum Keccak-256 digest of each raw public key. Both schemes sign the same raw 32-byte EIP-712 withdrawal digest in pure mode with the empty context; each signing operation uses fresh randomness. The derivation format is independent of the web client's release number.

## Public test vector

Anyone can reproduce both signing keys from these public test inputs.

```text
Passphrase       BrainPQ public recovery example
Email            vector@example.invalid

scrypt output    017d88db6fdcefc26f7588338ec79b3560f9847fde503c649d700b85875ea29a
Argon2id output  a2164f835a13afaee483c2828672cee1e8eaa2f81d633e697f968b98e76bfdca
SLH commitment   cef18f67f6ffcef1c33800a4ac73a750fba8080b6a856b0926f3dc7f1c430a26
ML commitment    b0796ce2b1f52b0b5a799008c893ebca054b3bce8c8ccc2e421809556ccd6899
```

The v3 stretching vector was independently reproduced with Node's native scrypt and Argon2id. The recovery test reproduces both public-key commitments and verifies both signatures with OpenSSL. Actual time depends on the device and implementation.
