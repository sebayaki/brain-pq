<div align="center">

# BrainPQ

**An Ethereum vault with two post-quantum signatures on every withdrawal.**

![Network: Ethereum](https://img.shields.io/badge/network-Ethereum-465884)
![Status: Research prototype](https://img.shields.io/badge/status-research_prototype-976225)
[![License: BUSL-1.1](https://img.shields.io/badge/license-BUSL--1.1-326854)](LICENSE)

[Protocol](docs/protocol.md) · [Development and tests](docs/development.md) · [License](LICENSE)

</div>

BrainPQ pairs **SLH-DSA-SHA2-128s** (hash-based) with **ML-DSA-44** (lattice-based). Each vault accepts a withdrawal only after both registered keys sign the same instruction. Someone else can submit the transaction and pay for gas.

**Research preview.** You can recover your keys locally and watch the holdings of a public Ethereum address. Creating a mainnet vault or signing and sending its withdrawals requires a released client that identifies the official factory. The contracts have not been independently audited.

### Inside a vault

1. **Recover your keys.** Enter your passphrase and optional email salt. BrainPQ derives both signing keys on your device. Anyone who guesses those inputs can reproduce both keys.
2. **Open your vault.** After the official deployment, the client can locate your vault from those keys or offer to create it. Creation costs **0.01 ETH** plus network gas.
3. **Choose an asset.** Each vault shows its ETH, tokens and collectibles together. Start a withdrawal from the holding you want to send and review the recipient and amount. The connected client reads the current vault nonce and sets a one-hour expiry.
4. **Approve the withdrawal.** Both keys sign the same transfer. For an air-gapped workflow, take the unsigned request to the offline signer, then bring the signed file back to a connected device for relay. BrainPQ charges no fee on deposits or withdrawals.

### Repository

| Directory | Contents |
| --- | --- |
| [`contracts/`](contracts) | Solidity factory, vault, signature verifiers, unit tests and Ethereum mainnet fork tests |
| [`web/`](web) | Vault interface, holdings, offline signer and single-file HTML build |
| [`docs/`](docs) | Protocol details, tool versions and reproducible test commands |

### Open the client

With Node.js 26.14.0, run `npm ci` followed by `npm run build`. Open `dist/index.html` directly or host it on GitHub Pages. Choose **Offline copy** to save the self-contained HTML file. The [derivation profile](docs/derivation.md) includes a public recovery vector.

### License

You can modify, redistribute, rebrand or commercially host BrainPQ under its [BUSL-1.1 additional use grant](LICENSE). Production vaults must be created through the official mainnet factory, which collects the same 0.01 ETH per creation. Each version converts to the [MIT License](LICENSE-MIT) four years after its first public distribution. The canonical factory address will appear in a [project release](https://github.com/sebayaki/brain-pq/releases).
