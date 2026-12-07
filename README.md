<div align="center">

# BrainPQ

**An Ethereum vault with two post-quantum signatures on every withdrawal.**

![Network: Ethereum](https://img.shields.io/badge/network-Ethereum-465884)
![Status: Research prototype](https://img.shields.io/badge/status-research_prototype-976225)
[![License: BUSL-1.1](https://img.shields.io/badge/license-BUSL--1.1-326854)](LICENSE)

[Protocol](docs/protocol.md) · [Development and tests](docs/development.md) · [License](LICENSE)

</div>

BrainPQ pairs **SLH-DSA-SHA2-128s** (hash-based) with **ML-DSA-44** (lattice-based). Each vault accepts a withdrawal only after both registered keys sign the same instruction. Someone else can submit the transaction and pay for gas.

**Status:** The factory, vault and signature verifiers are research implementations. They have no independent security audit or official mainnet deployment. The browser code currently reads balances. Offline key derivation and the signing interface are planned.

### How it works

1. **Derive two keys offline.** The planned client will derive separate signing keys from a passphrase and optional email salt. Anyone who guesses both inputs can recover both keys.
2. **Create a vault.** Preview the deterministic address, then deploy through the official factory. Creation costs **0.01 ETH** plus network gas. The same public keys and factory produce the same address for any gas payer.
3. **Receive assets.** Send ETH, ERC-20 tokens, ERC-721 collectibles or ERC-1155 assets to the deployed vault. Each withdrawal specifies exactly which asset, how much, and who receives it.
4. **Sign and withdraw.** Both signatures cover the chain, vault, asset, recipient, nonce and expiry. BrainPQ charges no fee on deposits or withdrawals.

### Repository

| Directory | Contents |
| --- | --- |
| [`contracts/`](contracts) | Solidity factory, vault, signature verifiers, unit tests and Ethereum mainnet fork tests |
| [`web/`](web) | Dependency-free browser module for ETH, USDC, USDT and DAI balances |
| [`docs/`](docs) | Protocol details, tool versions and reproducible test commands |

The planned client will run on GitHub Pages at `brainpq.sebayaki.com` and as a downloadable HTML file. Its offline mode will handle key derivation and signing. Looking up balances or sending transactions requires an Ethereum connection.

### License

You can modify, redistribute, rebrand or commercially host BrainPQ under its [BUSL-1.1 additional use grant](LICENSE). Production vaults must be created through the official mainnet factory, which collects the same 0.01 ETH per creation. Each version converts to the [MIT License](LICENSE-MIT) four years after its first public distribution. The canonical factory address will appear in a [project release](https://github.com/sebayaki/brain-pq/releases).
