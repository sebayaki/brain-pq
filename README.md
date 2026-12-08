<div align="center">

# BrainPQ

An EVM vault you recover from a passphrase. **Every withdrawal requires two post-quantum signatures.**

[Open BrainPQ](https://brainpq.sebayaki.com/) · [Security model](#security-model) · [Build and verify](#build-and-verify)

</div>

<p align="center">
  <img src="web/assets/readme-derivation.svg" width="388" alt="On your device, a passphrase and optional email salt pass through scrypt (512 MiB) and Argon2id (352 MiB). HKDF-SHA-256 derives a seed for each signing key.">
  <img src="web/assets/readme-flow.svg" width="388" alt="The hash-based SLH-DSA key and the lattice-based ML-DSA key sign the same withdrawal. The vault requires both signatures.">
</p>

**Unaudited research preview. Use at your own risk.** BrainPQ’s contracts are unaudited. Review the client and contract code and verify the deployment before use.

## Using a vault

1. **Create or find a vault.** Enter a passphrase and optional email salt. Choose a network. The client derives both keys locally and checks its address prediction against the selected factory before showing the address. Before creating a vault, re-enter the inputs to verify that they recover the same address and acknowledge that lost inputs cannot be reset. Any wallet can create the vault for the cost of network gas. Withdrawals require both signatures, even from the wallet that created it.
2. **Receive or watch.** After creation is confirmed on your chosen network, send its native currency, ERC-20 tokens, ERC-721 NFTs or ERC-1155 items to the vault address. **Watch vault** searches supported networks for the address. Select a discovered chain to see its verified holdings.
3. **Withdraw.** Unlock with the same inputs, choose **Send** on a holding and review the transfer. **Sign transfer** produces both signatures locally. **Submit with wallet** lets any compatible wallet broadcast and pay gas.

## Security model

### Two checks on the same instruction

The vault commits to the raw SLH public key and the canonical prepared ML public key with Keccak-256. For a withdrawal digest $d$, it checks both keys against those commitments and enforces the following rule.

```math
\mathrm{Verify}_{\mathrm{SLH}}(pk_s, d, \sigma_s) \;\land\; \mathrm{Verify}_{\mathrm{ML}}(pk_m, d, \sigma_m)
```

| Signature scheme | Built on | NIST target | Public key | Signature |
| :--- | :--- | :---: | ---: | ---: |
| [SLH-DSA-SHA2-128s](https://csrc.nist.gov/pubs/fips/205/final) | Hash functions (SPHINCS+) | Category 1 | 32 B | 7,856 B |
| [ML-DSA-44](https://csrc.nist.gov/pubs/fips/204/final) | Hard problems on module lattices | Category 2 | 1,312 B | 2,420 B |

If one scheme becomes forgeable, the other signature is still required, assuming its key stays secret and the verifier is sound. NIST benchmarks Category 1 against AES-128 key search and Category 2 against finding a collision in a 256-bit hash. These targets describe individual schemes and cannot be added into a vault security rating. [NIST security categories](https://csrc.nist.gov/Projects/Post-Quantum-Cryptography/Post-Quantum-Cryptography-Standardization/Evaluation-Criteria/Security-%28Evaluation-Criteria%29)

Both schemes sign the same 32-byte EIP-712 digest. It binds the chain, vault, asset, token ID, recipient, amount, nonce and expiry. A relayer can submit a signed transfer. Changing its destination invalidates both signatures, and a successful transfer consumes its nonce. [Vault contract](contracts/src/BrainPQVault.sol) · [EIP-712](https://eips.ethereum.org/EIPS/eip-712)

The same two signatures can also authorize one call from the vault to a contract. This is the way out for an asset that the four standard transfers cannot move, such as a CryptoPunk or a token that returns `false` after a successful transfer. The call digest binds the chain, vault, target, native currency value, call data, nonce, expiry and the one account allowed to submit it, so that account decides its gas and the transaction around it. The vault makes plain calls only and never uses `delegatecall`, so no other contract's code runs as the vault. While a transfer or call is running, the vault refuses to start another withdrawal or call. If the target reverts, the whole submission reverts and its nonce stays unused. The vault does not read what the target returns, so a target that reports failure without reverting still uses up the call. The hosted client does not build calls.

### One recovery secret

The browser normalizes both inputs with Unicode NFKC and encodes them as UTF-8. Case and passphrase whitespace matter. The optional email defaults to empty and is trimmed at both ends.

| Stage | Recovery profile | Output |
| :--- | :--- | :--- |
| [scrypt](https://www.rfc-editor.org/rfc/rfc7914) | $N=2^{19}$, $r=8$, $p=2$. Two jobs reuse a 512 MiB working array. | 32 bytes |
| [Argon2id](https://www.rfc-editor.org/rfc/rfc9106) | Takes the raw scrypt output. Version 19, 352 MiB, 8 passes, 1 lane. | 256-bit root |
| [HKDF-SHA-256](https://www.rfc-editor.org/rfc/rfc5869) | A separate label for each signature scheme. | 48-byte SLH seed and 32-byte ML seed |

The 256-bit root yields at most $2^{256}$ distinct seed pairs. With a known email salt, six words drawn independently and uniformly from a 7,776-word list give $\log_2(7776^6) \approx 77.5$ bits of passphrase entropy. Both memory-hard stages raise the cost of each guess. A favorite quotation can be guessed early, and anyone can check a guess offline against the public key commitments. The app's meter estimates guesswork, and the entry form asks for confirmation before it continues with an estimate below 40 bits. [EFF word lists](https://www.eff.org/dice) · [Exact salts and labels](web/src/keys.mjs) · [Public recovery vector and OpenSSL checks](web/test/keys.test.mjs)

### Remaining risks

- **Lost or exposed inputs affect both keys.** Anyone who learns the passphrase and salt can regenerate both. There is no password reset, administrator override or key rotation.
- **A signed call can do anything the vault can.** The vault cannot tell what call data means. A single call can approve a spender for every token of one contract or move an asset anywhere. Sign a call only after checking its target and data yourself. The submitter chooses the gas. A target that carries on after one of its inner steps runs out of gas can finish without that step, and the call is used up all the same. The submitter is an ordinary account on that chain. If it sends transactions on behalf of others, or its own signature scheme is broken, someone else can submit a call you already signed with gas of their choosing, but cannot change its target, value or data.
- **The client and chain remain trusted.** A compromised browser or modified HTML can capture the inputs or sign the wrong transfer. The selected chain’s consensus and the on-chain verifier implementations are also part of the security model. Transfers are public, and holdings lookups reveal the vault address to public network services.
- **Key preparation trades creation gas for cheaper withdrawals.** The factory expands the 1,312-byte ML public key once. It commits to 20,544 bytes comprising the public-key digest, transformed public vector, and expanded matrix. The client regenerates these public bytes offline and includes them with each withdrawal. The vault checks their hash before running both verifiers. [Solidity preparation](contracts/src/MLDSAKey.sol) · [Client preparation](web/src/prepared-ml-key.mjs)
- **A verifier bug can lock funds.** The on-chain ML-DSA-44 verifier and its Keccak helper use unaudited research code from Fireblocks. If either signature verifier consistently rejects a vault’s valid signatures, even the owner can lose access to its funds. The factory checks a minimum count of large centered coefficients. Honest key generation is established locally by the client. The shared Keccak helper is bound by runtime hash. Its underlying permutation bytecode has no preserved source generator. [Pinned upstream safety report](https://github.com/fireblocks-labs/evm-ml-dsa-verifier/blob/cca262b537a5ac2ee55efb427e5c61de0308e566/docs/SAFETY.md) · [Helper provenance](https://github.com/fireblocks-labs/evm-ml-dsa-verifier/blob/cca262b537a5ac2ee55efb427e5c61de0308e566/helpers/README.md)

A local Anvil Amsterdam replay used the same Sepolia ETH withdrawal instruction and both original signatures. Gas includes calldata. Signatures, recipient state, token contracts and network gas schedules affect actual costs. [Original withdrawal receipt](https://sepolia.etherscan.io/tx/0x9ef7bda8534f99339c3287df159f82a18f9f2aa93726d6c791c67c647c39f5c5)

| Operation | v0.9.1 | Prepared ML key |
| :--- | ---: | ---: |
| Create one vault | 5,515,030 gas | 13,376,545 gas |
| Withdraw ETH | 13,089,112 gas | 3,717,097 gas |
| Withdrawal calldata | 12,132 bytes | 31,364 bytes |

The signed call added 923 bytes of vault code after these measurements. Simulated against Sepolia state, creating a vault now uses 14,790,635 gas, and a signed call to a contract that does nothing uses about 3.8 million gas.

## Build and verify

The following commands run from the repository root with Node.js **26.14.0**, Foundry **1.10.1** and Solidity **0.8.39**.

```sh
npm ci
npm test
npm run build
cd contracts
forge test
# Set MAINNET_RPC_URL to an archive RPC serving block 24,000,000.
FOUNDRY_PROFILE=fork forge test -vv
```

To exercise vault creation and both signatures locally, start Anvil on the desired chain ID. For Ethereum, run `anvil --chain-id 1 --hardfork cancun` and `node contracts/scripts/smoke-prepared-vault.mjs 8545 ethereum` in another terminal. For Sepolia, use `anvil --chain-id 11155111 --hardfork amsterdam --gas-limit 200000000` and pass `sepolia` instead. The smoke test accepts only a loopback Anvil node and estimates deployment gas on that node.

Open `dist/index.html` directly, or choose **Offline Client** in the app to save the single-file client. Key recovery works offline. Fetching balances and submitting transactions require a connection. The page's Content Security Policy pins the application script and stylesheet by SHA-256. The script includes both the key and strength-estimation workers. Connections are restricted to the configured RPC providers and token indexes. The build writes the HTML checksum to `dist/SHA256SUMS.txt`.

The client starts on Sepolia and remembers your network selection. Published deployments are generated from transaction receipts. A network awaiting receipt publication can use the pinned CREATE2 plan only after the live factory, its verifiers and the predicted vault address pass the same checks. [Release registry](web/src/deployment.json)

### Deploy to Sepolia or mainnet

From the repository root, run `npm ci` and set `TEST_PRIVATE_KEY` in the untracked `.env`. Use `BRAINPQ_ENV_FILE` to select an existing file elsewhere. To use a different RPC, set the uppercase target name followed by `_RPC_URL`, such as `SEPOLIA_RPC_URL`. Run the command for the network you intend to deploy to.

```sh
npm run deploy -- ethereum
npm run deploy -- base
npm run deploy -- arbitrum
npm run deploy -- optimism
npm run deploy -- bnb
npm run deploy -- robinhood
npm run deploy -- polygon
npm run deploy -- avalanche
npm run deploy -- arc
npm run deploy -- sepolia
```

Each command signs locally and pays network gas for up to four CREATE2 transactions. All targets use the same salts and predicted factory address, `0x99Fac791264Cf311180B0a2a7acA07d87305caE0`. The command verifies the canonical deployer, all four init code hashes, and the deployed runtime at each address. Rerunning skips matching contracts and checks for pending transactions recorded in `contracts/deployments/<network>/`. After confirmation the script verifies all four original transactions, checks the vault prediction and updates the release registry. If contracts were deployed separately, compile the contracts and run `npm run verify:deployment -- <network> <slh-tx> <helper-tx> <ml-tx> <factory-tx>` using an archive RPC for that network. Review and commit the resulting `web/src/deployment.json` to include the receipt-backed deployment in the offline client. The registry contains public deployment data only. [Pinned addresses, salts and code hashes](contracts/scripts/mainnet-create2.json) · [CREATE2 deployer specification](https://eips.ethereum.org/EIPS/eip-7997)

Development releases use `0.x.y`. Increment the minor version for features, layout changes or incompatible changes to vault recovery. Pages increments the patch for other changes on `main`. Reserve **v1.0.0** for the first production release.

## Related research

- The designs behind the two signature standards are described in [The SPHINCS+ Signature Framework](https://eprint.iacr.org/2019/1086) and [CRYSTALS–Dilithium](https://eprint.iacr.org/2017/633).
- Khodaiemehr, Bagheri and Feng study contract custody on unmodified Ethereum using a sidechain, checkpoints and fraud proofs. Their proof applies to that protocol. BrainPQ verifies both signatures directly in Ethereum contracts. [PQ-Vault preprint](https://arxiv.org/abs/2610.29230)

## License

BrainPQ is distributed under the [MIT License](LICENSE).

The Fireblocks ML-DSA kernels, helper runtime and adapted verifier use the upstream MIT license. [Vendored license](contracts/src/vendor/fireblocks/LICENSE) · [Pinned source](https://github.com/fireblocks-labs/evm-ml-dsa-verifier/tree/cca262b537a5ac2ee55efb427e5c61de0308e566)

## Support BrainPQ

Donate to **sebayaki.eth**.

`0x980Cd99311f3b3264f5dfdCE33D204A8d6d492E4`
