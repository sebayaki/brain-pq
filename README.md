<div align="center">

# BrainPQ

An Ethereum vault you recover from a passphrase. **Every withdrawal requires two post-quantum signatures.**

[Try BrainPQ on Sepolia](https://brainpq.sebayaki.com/) · [Security model](#security-model) · [Build and verify](#build-and-verify)

</div>

<p align="center">
  <img src="web/assets/readme-derivation.svg" width="388" alt="On your device, a passphrase and optional email salt pass through scrypt (512 MiB) and Argon2id (352 MiB). HKDF-SHA-256 derives a seed for each signing key.">
  <img src="web/assets/readme-flow.svg" width="388" alt="The hash-based SLH-DSA key and the lattice-based ML-DSA key sign the same withdrawal. The vault requires both signatures.">
</p>

**Sepolia research preview.** The contracts have not been independently audited. Use test assets only.

## Using a vault

1. **Create or find a vault.** Enter a passphrase and optional email salt. The client derives both keys and predicts the vault address on your device. Before creating a vault, re-enter the inputs to verify that they recover the same address and acknowledge that lost inputs cannot be reset. Anyone can pay the **0.01 Sepolia ETH** creation fee plus gas. Paying for deployment grants no withdrawal rights.
2. **Receive or watch.** After creation is confirmed, send ETH, ERC-20 tokens, ERC-721 NFTs or ERC-1155 items to the vault address. **Watch vault** opens a verified vault's holdings with just its address.
3. **Withdraw.** Unlock with the same inputs, choose **Send** on a holding and review the transfer. **Sign transfer** produces both signatures locally. **Submit with wallet** lets any Ethereum wallet broadcast and pay gas. BrainPQ charges no deposit or withdrawal fee.

## Security model

### Two checks on the same instruction

The vault stores a Keccak-256 commitment to each public key. For a withdrawal digest $d$, it checks both keys against those commitments and enforces the following rule.

```math
\operatorname{Verify}_{\mathrm{SLH}}(pk_s, d, \sigma_s) \;\land\; \operatorname{Verify}_{\mathrm{ML}}(pk_m, d, \sigma_m)
```

| Signature scheme | Built on | NIST target | Public key | Signature |
| :--- | :--- | :---: | ---: | ---: |
| [SLH-DSA-SHA2-128s](https://csrc.nist.gov/pubs/fips/205/final) | Hash functions (SPHINCS+) | Category 1 | 32 B | 7,856 B |
| [ML-DSA-44](https://csrc.nist.gov/pubs/fips/204/final) | Hard problems on module lattices | Category 2 | 1,312 B | 2,420 B |

If one scheme becomes forgeable, the other signature is still required, assuming its key stays secret and the verifier is sound. NIST benchmarks Category 1 against AES-128 key search and Category 2 against finding a collision in a 256-bit hash. These targets describe individual schemes and cannot be added into a vault security rating. [NIST security categories](https://csrc.nist.gov/Projects/Post-Quantum-Cryptography/Post-Quantum-Cryptography-Standardization/Evaluation-Criteria/Security-%28Evaluation-Criteria%29)

Both schemes sign the same 32-byte EIP-712 digest. It binds the chain, vault, asset, token ID, recipient, amount, nonce and expiry. A relayer can submit a signed transfer. Changing its destination invalidates both signatures, and a successful transfer consumes its nonce. [Vault contract](contracts/src/BrainPQVault.sol) · [EIP-712](https://eips.ethereum.org/EIPS/eip-712)

### One recovery secret

The browser normalizes both inputs with Unicode NFKC and encodes them as UTF-8. Case and passphrase whitespace matter. The optional email defaults to empty and is trimmed at both ends.

| Stage | Recovery profile | Output |
| :--- | :--- | :--- |
| [scrypt](https://www.rfc-editor.org/rfc/rfc7914) | $N=2^{19}$, $r=8$, $p=2$. Two jobs reuse a 512 MiB working array. | 32 bytes |
| [Argon2id](https://www.rfc-editor.org/rfc/rfc9106) | Takes the raw scrypt output. Version 19, 352 MiB, 8 passes, 1 lane. | 256-bit root |
| [HKDF-SHA-256](https://www.rfc-editor.org/rfc/rfc5869) | A separate label for each signature scheme. | 48-byte SLH seed and 32-byte ML seed |

The 256-bit root yields at most $2^{256}$ distinct seed pairs. With a known email salt, six words drawn independently and uniformly from a 7,776-word list give $\log_2(7776^6) \approx 77.5$ bits of passphrase entropy. Both memory-hard stages raise the cost of each guess. A favorite quotation can be guessed early, and anyone can check a guess offline against the public key commitments. The app's meter estimates guesswork. [EFF word lists](https://www.eff.org/dice) · [Exact salts and labels](web/src/keys.mjs) · [Public recovery vector and OpenSSL checks](web/test/keys.test.mjs)

### Remaining risks

- **Lost or exposed inputs affect both keys.** Anyone who learns the passphrase and salt can regenerate both. There is no password reset, administrator override or key rotation.
- **The client and chain remain trusted.** A compromised browser or modified HTML can capture the inputs or sign the wrong transfer. Ethereum consensus and the on-chain verifier implementations are also part of the security model. Transfers are public, and holdings lookups reveal the vault address to public network services.
- **On-chain verification costs gas.** The two signatures alone occupy **10,276 bytes**. One confirmed Sepolia ETH withdrawal used **13,089,112 gas**. Gas usage varies with the signatures and transfer. [Transaction receipt](https://sepolia.etherscan.io/tx/0x9ef7bda8534f99339c3287df159f82a18f9f2aa93726d6c791c67c647c39f5c5)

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

Open `dist/index.html` directly, or choose **Offline Client** in the app to save the single-file client. Key recovery works offline. Fetching balances and submitting transactions require a connection. The build writes the HTML checksum to `dist/SHA256SUMS.txt`.

The Sepolia factory (chain ID `11155111`) uses CREATE2 to bind each address to its key commitments and verifiers. The deployment record pins the factory, verifiers and code hashes. [Factory on Sepolia](https://sepolia.etherscan.io/address/0x20bbeda9C78D4E689a5092a69d3571409b0E790a) · [Deployment record](web/src/deployment.json) · [Verification script](contracts/scripts/verify-sepolia.mjs)

Development releases use `0.x.y`. Increment the minor version for features, layout changes or incompatible changes to vault recovery. Pages increments the patch for other changes on `main`. Reserve **v1.0.0** for the first production release.

## Related research

- The designs behind the two signature standards are described in [The SPHINCS+ Signature Framework](https://eprint.iacr.org/2019/1086) and [CRYSTALS–Dilithium](https://eprint.iacr.org/2017/633).
- Khodaiemehr, Bagheri and Feng study contract custody on unmodified Ethereum using a sidechain, checkpoints and fraud proofs. Their proof applies to that protocol. BrainPQ verifies both signatures directly in Ethereum contracts. [PQ-Vault preprint](https://arxiv.org/abs/2610.29230)

## License

The BUSL-1.1 additional use grant permits production use, including modified clients, for vaults created through the official mainnet factory with its creation fee paid. Each version converts to MIT four years after its first public distribution. [License and grant](LICENSE) · [MIT terms](LICENSE-MIT)
