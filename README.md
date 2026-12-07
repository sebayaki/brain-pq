# BrainPQ

![Network: Ethereum mainnet](https://img.shields.io/badge/network-Ethereum_mainnet-4355a5)
[![License: BUSL-1.1](https://img.shields.io/badge/license-BUSL--1.1-326854)](LICENSE)

BrainPQ is an experimental personal vault for Ethereum. The design requires two signatures for each withdrawal, one hash-based and one lattice-based. The owner can reproduce both signing keys offline from a passphrase and an optional email salt.

**Development status.** The repository includes a read-only balance reader for ETH, USDC, USDT and DAI. The vault contracts and signing client are planned. There is no official mainnet factory or deposit address yet.

## How a vault will work

1. **Derive the keys offline.** Enter a passphrase and an optional email salt. The client will stretch the inputs and derive separate signing keys for SLH-DSA and ML-DSA. A local guesswork estimate will show how predictable the inputs appear. Email will count toward the estimate only if the user explicitly marks it private. Losing either the passphrase or a salt used at creation can prevent recovery.
2. **Create the vault on Ethereum.** The client will predict the address from the public keys and the official factory. A gas-paying account will call `BrainPQFactory` to deploy the vault with `CREATE2`. The factory will charge a one-time **0.01 ETH** creation fee, payable to `0x504326f3Dc9b4dE9191D34144b5280Cf4Eb8EC97`. This is the treasury address.
3. **Receive assets.** Once deployment is confirmed, the vault address will accept ETH, ERC-20 tokens and ERC-721 or ERC-1155 assets. The client will read common balances directly, discover other assets from transfer logs and remember manually added assets for each vault. NFT receiver callbacks will accept safe transfers without maintaining an onchain inventory.
4. **Sign a withdrawal offline.** Both keys will sign the same withdrawal, binding the chain, vault, recipient, asset, amount or token ID, and nonce. A gas-paying account can submit it. The vault must verify both signatures before releasing assets. Deposits and withdrawals carry no BrainPQ fee. Ethereum gas fees still apply.

Compromising one signature scheme alone would leave the other signature requirement in place. Guessing the shared passphrase and salt would recover **both** keys. The strength estimate is a model of guessing cost. It does not measure entropy or establish the security of the vault implementation.

The planned browser client will be published through GitHub Pages at `brainpq.sebayaki.com` and as a downloadable, self-contained HTML file. Derivation and signing will work offline. Reading balances, deploying a vault and broadcasting a withdrawal require a connection to Ethereum.

## Try the balance reader

Use an Ethereum mainnet provider with an EIP-1193 `request` method. The reader requires only a public address. It requests all four balances at the same block height and returns integer base units with each asset's decimal precision.

```js
import { readMainnetBalances } from './src/balances.mjs';

const { balances } = await readMainnetBalances(provider, address);
for (const { symbol, balance, decimals, error } of balances) {
  console.log(symbol, error ?? `${balance} base units (${decimals} decimals)`);
}
```

A failed asset read returns `balance: null` and an error. A successful read of an empty balance returns `0n`. A network mismatch rejects the request. Run the tests with Node.js from the repository root.

```sh
node --test
```

## License

First-party contracts and client code use the [Business Source License 1.1](LICENSE). You may modify, redistribute, rebrand or host the client commercially and use it to create and manage vaults through the official Ethereum mainnet factory. The factory collects the same 0.01 ETH fee per creation regardless of the interface used. The grant covers offline signing and recovery for those vaults.

During the BUSL period, operating a separate production factory using this code requires a separate license. Non-production forks, audits and tests are permitted. Each version converts to the [MIT License](LICENSE-MIT) four years after its own first public distribution. The official factory address will be identified in a [project release](https://github.com/sebayaki/brain-pq/releases).
