<div align="center">

# BrainPQ

**An Ethereum vault with two post-quantum signatures on every withdrawal.**

![Network: Ethereum Sepolia](https://img.shields.io/badge/testnet-Sepolia-465884)
![Status: Research prototype](https://img.shields.io/badge/status-research_prototype-976225)
[![License: BUSL-1.1](https://img.shields.io/badge/license-BUSL--1.1-326854)](LICENSE)

[Open the Sepolia app](https://brainpq.sebayaki.com/) · [Sepolia deployment](docs/deploy-sepolia.md) · [Protocol](docs/protocol.md) · [Development and tests](docs/development.md) · [License](LICENSE)

</div>

BrainPQ pairs **SLH-DSA-SHA2-128s** (hash-based) with **ML-DSA-44** (lattice-based). Each vault accepts a withdrawal only after both registered keys sign the same instruction. Someone else can submit the transaction and pay for gas.

**Sepolia research preview.** The browser client targets Ethereum Sepolia (chain ID 11155111). Use Sepolia test ETH for creation and transfers. The contracts have not been independently audited.

### Inside a vault

1. **Recover your keys.** Enter your passphrase and optional email salt. The client recovers both signing keys offline using scrypt (512 MiB, `p=2`) followed by eight passes of Argon2id (352 MiB).
2. **Create or find a vault.** The client derives its address locally. If the vault is new, choose **Create vault** and select an Ethereum wallet to pay **0.01 Sepolia ETH** plus gas. You can also use the browser inside a mobile wallet.
3. **Choose an asset.** Each vault shows its ETH, tokens and collectibles together. For read-only access, choose **Watch vault** and enter the address of a deployed BrainPQ vault. Start a withdrawal from the holding you want to send and review the recipient and amount. The connected client reads the current vault nonce and sets a one-hour expiry.
4. **Approve the withdrawal.** Choose **Sign transfer** to sign with both keys on this device. Choose **Submit with wallet** and confirm in the Ethereum wallet paying gas. BrainPQ charges no fee on deposits or withdrawals.

### Repository

| Directory | Contents |
| --- | --- |
| [`contracts/`](contracts) | Solidity factory, vault, signature verifiers, unit tests and Ethereum mainnet fork tests |
| [`web/`](web) | Vault interface, holdings, local signing and single-file HTML build |
| [`docs/`](docs) | Protocol details, tool versions and reproducible test commands |

### Open the client

With Node.js 26.14.0, run `npm ci` followed by `npm run build`. Open `dist/index.html` directly or host it on GitHub Pages. Choose **Offline Client** to save the self-contained HTML file. The footer shows its release version. The [derivation profile](docs/derivation.md) includes a public recovery vector.

### License

You can modify, redistribute, rebrand or commercially host BrainPQ under its [BUSL-1.1 additional use grant](LICENSE). Production vaults must be created through the official mainnet factory, which collects the same 0.01 ETH per creation. Each version converts to the [MIT License](LICENSE-MIT) four years after its first public distribution. The canonical factory address will appear in a [project release](https://github.com/sebayaki/brain-pq/releases).
