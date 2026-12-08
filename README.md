<div align="center">

# BrainPQ

An EVM vault you recover from a passphrase. **Every withdrawal requires two post-quantum signatures.**

[Open BrainPQ](https://brainpq.sebayaki.com/) · [Security model](#security-model) · [Build and verify](#build-and-verify)

https://github.com/user-attachments/assets/8eb68981-dc83-4710-b86e-07048764a4ef

[Download the demo (MP4, 48 seconds)](demo.mp4?raw=true)

</div>

**Unaudited research preview. Use at your own risk.** Review the code and verify the deployment before depositing.

## Using a vault

1. **Create or find a vault.** Enter your passphrase and optional email salt, then choose a network. Your browser derives both keys and checks the address with the factory. For a new vault, repeat the inputs to confirm the address and acknowledge that lost inputs cannot be reset. Any wallet can pay for creation. Only the two keys authorize withdrawals.
2. **Receive or watch.** Once creation is confirmed, the vault can receive native currency, ERC-20 tokens, ERC-721 NFTs and ERC-1155 items. **Watch vault** finds the address across supported networks. Pick a chain to see its holdings.
3. **Withdraw.** Unlock with the same inputs and choose **Send** on a holding. Review the transfer, then choose **Sign transfer** to sign with both keys locally. **Submit with wallet** lets any compatible wallet broadcast it and pay gas.

**Check before depositing.** Original CryptoPunks and other NFTs with custom transfer methods can get stuck permanently. So can tokens whose `transfer` returns `false`. That return value reverts the withdrawal, including any balance change. [Vault withdrawal logic](contracts/src/BrainPQVault.sol)

## Security model

<p align="center">
  <img src="web/assets/readme-derivation.svg" width="388" alt="On your device, a passphrase and optional email salt pass through scrypt (512 MiB) and Argon2id (352 MiB). HKDF-SHA-256 derives a seed for each signing key.">
  <img src="web/assets/readme-flow.svg" width="388" alt="The hash-based SLH-DSA key and the lattice-based ML-DSA key sign the same withdrawal. The vault requires both signatures.">
</p>

### Two signatures per withdrawal

Both keys sign the same 32-byte EIP-712 digest $d$. It binds the chain ID, vault, asset type, token contract and ID, recipient, amount, nonce and expiry. Changing the recipient invalidates both signatures. A successful withdrawal consumes the nonce. [Vault contract](contracts/src/BrainPQVault.sol) · [EIP-712](https://eips.ethereum.org/EIPS/eip-712)

The vault checks the raw SLH public key and the canonical prepared ML public key against their Keccak-256 commitments, then verifies both signatures.

```math
\mathrm{Verify}_{\mathrm{SLH}}(pk_s, d, \sigma_s) \;\land\; \mathrm{Verify}_{\mathrm{ML}}(pk_m, d, \sigma_m)
```

| Signature scheme | Basis | NIST target | Public key | Signature |
| :--- | :--- | :---: | ---: | ---: |
| [SLH-DSA-SHA2-128s](https://csrc.nist.gov/pubs/fips/205/final) | Hash functions (SPHINCS+) | Category 1 | 32 B | 7,856 B |
| [ML-DSA-44](https://csrc.nist.gov/pubs/fips/204/final) | Module lattices | Category 2 | 1,312 B | 2,420 B |

If one scheme becomes forgeable, the other still protects withdrawals while its key stays secret and its verifier is sound. NIST compares Category 1 to AES-128 key search and Category 2 to finding a collision in a 256-bit hash. Each rating applies only to its own scheme. [NIST security categories](https://csrc.nist.gov/Projects/Post-Quantum-Cryptography/Post-Quantum-Cryptography-Standardization/Evaluation-Criteria/Security-%28Evaluation-Criteria%29)

### One recovery secret

The browser applies Unicode NFKC to both inputs and encodes them as UTF-8. Case and passphrase whitespace matter. The email salt is trimmed at both ends and defaults to an empty string.

| Stage | Settings | Output |
| :--- | :--- | :--- |
| [scrypt](https://www.rfc-editor.org/rfc/rfc7914) | $N=2^{19}$, $r=8$, $p=2$. Both jobs reuse one 512 MiB array. | 32 bytes |
| [Argon2id](https://www.rfc-editor.org/rfc/rfc9106) | Raw scrypt output, version 19, 352 MiB, 8 passes, 1 lane | 256-bit root |
| [HKDF-SHA-256](https://www.rfc-editor.org/rfc/rfc5869) | One label per scheme | 48-byte SLH seed, 32-byte ML seed |

The root yields at most $2^{256}$ seed pairs. With a known salt, six words drawn independently and uniformly from a 7,776-word list give $\log_2(7776^6) \approx 77.5$ bits of entropy. Anyone can test guesses offline against the public commitments. Both memory-hard stages slow each guess, but a familiar quotation may be guessed early. The app asks for confirmation when it estimates less than 40 bits of guesswork. [EFF word lists](https://www.eff.org/dice) · [Exact salts and labels](web/src/keys.mjs) · [Recovery vector and OpenSSL checks](web/test/keys.test.mjs)

### Remaining risks

- **Recovery.** Anyone with your passphrase and salt can regenerate both keys. There is no reset, administrator override or key rotation.
- **Browser and network.** A compromised browser or modified HTML can steal your inputs or sign a different transfer. Security also depends on chain consensus and the on-chain verifiers. Transfers are public, and holdings lookups reveal the vault address to RPC and token index providers.
- **Verifier bugs.** A verifier that rejects valid signatures can lock funds. The ML-DSA verifier and Keccak helper use unaudited Fireblocks research code. The factory requires at least 512 large centered coefficients in the ML key. Honest key generation still depends on the client. The verifier pins the helper’s runtime hash. Its permutation bytecode has no preserved source generator. [Upstream safety report](https://github.com/fireblocks-labs/evm-ml-dsa-verifier/blob/cca262b537a5ac2ee55efb427e5c61de0308e566/docs/SAFETY.md) · [Helper provenance](https://github.com/fireblocks-labs/evm-ml-dsa-verifier/blob/cca262b537a5ac2ee55efb427e5c61de0308e566/helpers/README.md)

### Key preparation and gas

To make withdrawals cheaper, the factory prepares the ML key at creation. It expands 1,312 bytes into 20,544 bytes containing the key digest, transformed public vector and expanded matrix. The vault stores their hash. For each withdrawal, the client rebuilds those bytes offline and submits them with the signatures. The vault verifies the hash and both signatures. [Solidity preparation](contracts/src/MLDSAKey.sol) · [Client preparation](web/src/prepared-ml-key.mjs)

| Operation | 200 runs | 20,000 runs |
| :--- | ---: | ---: |
| Create a vault (3 transactions) | 8,639,552 gas | 7,578,949 gas |
| Withdraw ETH (4 transactions) | 3,619,027 gas | 3,205,422 gas |

Average gas per transaction on local Anvil. Costs vary with inputs, signatures, recipient state and the network’s gas schedule.

## Build and verify

From the repo root, use Node.js **26.14.0**, Foundry **1.10.1** and Solidity **0.8.39**. The release targets Cancun with via-IR and **20,000 optimizer runs**.

```sh
npm ci
npm test
(cd contracts && forge test)
npm run build
```

Open `dist/index.html`, or download **Offline Client** from the app. You can recover keys offline. Balance lookups and transaction submission need a connection.

<details>
<summary>Fork and end-to-end tests</summary>

For fork tests, set `MAINNET_RPC_URL` to an Ethereum archive RPC serving block `24,000,000`.

```sh
(cd contracts && FOUNDRY_PROFILE=fork forge test -vv)
```

The smoke test creates a vault and withdraws with both signatures. It estimates gas on loopback Anvil. Run these in two terminals from the repo root.

```sh
# Terminal 1
anvil --chain-id 1 --hardfork cancun
# Terminal 2
node contracts/scripts/smoke-prepared-vault.mjs 8545 ethereum
```

For Sepolia, start `anvil --chain-id 11155111 --hardfork amsterdam --gas-limit 200000000` and pass `sepolia` to the script.

</details>

<details>
<summary>Offline client and deployment checks</summary>

The HTML checksum is in `dist/SHA256SUMS.txt`. The Content Security Policy pins the script and stylesheet by SHA-256 and restricts connections to configured RPC providers and token indexes. The script includes both the key and strength-estimation workers.

The client starts on Ethereum mainnet and remembers your network choice. The release registry includes the four deployment receipts for each of the nine mainnets and Sepolia. The client checks the selected network’s factory, verifiers and predicted vault address onchain. [Release registry](web/src/deployment.json)

</details>

## Publish the site

Sign in to GitHub CLI with `gh auth login`, push the changes you want to publish to `main`, then run:

```sh
npm run deploy
```

Pushes to `main` run CI. This command starts the Pages workflow for the current remote `main`, or joins its active run. A designated reviewer can run the same command to approve the `github-pages` deployment from the terminal. It prints the run URL and waits for publication.

**v1.0.0** is the first mainnet release. Increment the major version for incompatible derivation or contract changes and the minor version for new features or layout changes. A manual release bumps the patch by default and reuses the tag when republishing the same revision.

## Deploy the contracts

Enable your target networks in Alchemy. Deployment and verification use one app key to build each network’s RPC URL. Save these keys in `contracts/.env` (gitignored), or point `BRAINPQ_ENV_FILE` to another file. [Alchemy network endpoints](https://www.alchemy.com/docs/reference/node-supported-chains)

```dotenv
TEST_PRIVATE_KEY=
ALCHEMY_API_KEY=
```

```sh
npm run deploy:contract -- sepolia
```

For mainnet, replace `sepolia` with `ethereum`, `base`, `arbitrum`, `optimism`, `bnb`, `robinhood`, `polygon`, `avalanche` or `arc`. You sign up to four CREATE2 transactions locally and pay network gas. Shared salts give every chain the same predicted factory address, `0x99facb5e356c63bff8E92c10Eec707777298d3C5`. [Addresses, salts and code hashes](contracts/scripts/mainnet-create2.json) · [CREATE2 deployer specification](https://eips.ethereum.org/EIPS/eip-7997)

<details>
<summary>Resume a deployment or verify existing contracts</summary>

Rerun the same command to skip matching contracts and resume pending transactions in `contracts/deployments/<network>/<factory-address>/`. The script checks the client’s vault creation code, the canonical deployer, all four init code hashes and the runtime at each deployed address. After checking the four receipts and the factory’s vault address prediction, it updates the release registry.

For contracts deployed separately, run `(cd contracts && forge build)` and supply the original transaction hashes in deployment order. Verification needs an archive RPC for that network.

```text
npm run verify:deployment -- <network> <slh-tx> <helper-tx> <ml-tx> <factory-tx>
```

Review and commit the resulting `web/src/deployment.json` to include the verified receipts in the offline client. The registry contains only public deployment data.

</details>

## Related research

- The signature schemes build on [The SPHINCS+ Signature Framework](https://eprint.iacr.org/2019/1086) and [CRYSTALS–Dilithium](https://eprint.iacr.org/2017/633).
- Khodaiemehr, Bagheri and Feng study custody on unmodified Ethereum using a sidechain, checkpoints and fraud proofs. Their proof covers that protocol. BrainPQ verifies both signatures in its EVM contracts. [PQ-Vault preprint](https://arxiv.org/abs/2610.29230)

## License

BrainPQ uses the [MIT License](LICENSE). The Fireblocks ML-DSA kernels, helper runtime and adapted verifier retain their upstream MIT license. [Vendored license](contracts/src/vendor/fireblocks/LICENSE) · [Pinned source](https://github.com/fireblocks-labs/evm-ml-dsa-verifier/tree/cca262b537a5ac2ee55efb427e5c61de0308e566)

## Support BrainPQ

Donations to **sebayaki.eth** · `0x980Cd99311f3b3264f5dfdCE33D204A8d6d492E4`
