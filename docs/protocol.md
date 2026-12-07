# Vault protocol

The testnet client targets Ethereum Sepolia (chain ID 11155111). A release pins its factory and verifiers to one chain. Signing keys can be derived offline, and every withdrawal binds its chain ID and vault address. Mainnet production releases use the official mainnet factory.

## Creation

Each vault has two immutable public-key commitments, in SLH-DSA then ML-DSA order. Each commitment is the Ethereum Keccak-256 digest of the raw public key. The factory fixes two distinct verifier contract addresses when it is deployed. A production deployment must pin the reviewed, non-upgradeable verifier code for both roles.

Call `predictVault(slhKeyHash, mlKeyHash)` on the intended factory to preview the address. Call `createVault` with the same hashes and exactly `0.01 ether`. The factory deploys the vault with CREATE2 and forwards the creation fee to `0x504326f3Dc9b4dE9191D34144b5280Cf4Eb8EC97` in one transaction. If either step fails, both revert. The `VaultCreated` event identifies the new address and its key commitments.

CREATE2 uses a zero salt. The initialization code already binds both key commitments and the factory's verifier addresses. The result also depends on the factory address and the compiled vault creation bytecode. The transaction sender has no effect on the result or the authority to withdraw.

## Signing

Both schemes sign the **32 raw bytes** returned by `withdrawalDigest`, in pure mode with an empty signature context. The domain is EIP-712 with name `BrainPQVault`, version `1`, the current chain ID and the vault address. The signed type is:

```text
Withdrawal(uint8 kind,address token,address recipient,uint256 amount,uint256 tokenId,uint256 nonce,uint256 deadline)
```

| Kind | Asset | Token address | Amount | Token ID |
| --- | --- | --- | --- | --- |
| 0 | ETH | Zero address | Wei | 0 |
| 1 | ERC-20 | Token contract | Base units | 0 |
| 2 | ERC-721 | Collection | 1 | Item ID |
| 3 | ERC-1155 | Collection | Units | Item ID |

Anyone can submit the signed withdrawal with both raw public keys and signatures. The recipient and amount must be nonzero. The nonce starts at zero and advances once per successful withdrawal. The deadline is an inclusive Unix timestamp in seconds. A failed transfer reverts the nonce update. ERC-1155 batch deposits are supported, and each withdrawal names a single token ID.

The SLH public key and signature occupy 32 and 7,856 bytes. The ML public key and signature occupy 1,312 and 2,420 bytes. See [FIPS 205](https://csrc.nist.gov/pubs/fips/205/final), [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) and [EIP-712](https://eips.ethereum.org/EIPS/eip-712).

## Client and recovery

A local Web Worker runs scrypt followed by Argon2id, then derives the two signing keys with distinct HKDF labels. Locking the keys terminates the worker. See the [key derivation specification](derivation.md).

The input meter runs zxcvbn locally with the bundled English and common-password dictionaries. It credits a private email only when selected and uses the local part before a plus tag. Human phrases, quotations and personal identifiers can be much easier to guess than this heuristic suggests. Losing the exact inputs can prevent recovery.

Opening a watched vault first verifies it against the official Sepolia deployment, then reads its ETH and test USDC at the same block height. In the background, the client asks the public Sepolia Blockscout index for token contracts and collectible IDs, then checks balances and ownership on Ethereum. If the index is unavailable, the client searches finalized incoming transfers in batches, starting with recent blocks. An interrupted search resumes from saved block cursors. Known balances remain visible while discovery proceeds. A token contract and collectible ID can also be added directly.

The verification lookup sends the entered address to the configured RPC. Token discovery sends the verified vault address to the token index. The local watchlist stores vault addresses, token references and discovery cursors. Key recovery works offline. The client reads the current vault nonce online, signs the withdrawal locally and submits it through the selected Ethereum wallet.

A release with an official deployment must include its chain ID, factory and verifier addresses, bytecode hashes, creation block and compiled vault creation code. The client checks the local CREATE2 prediction against the factory. Before submission, the client verifies both signatures, key commitments, nonce and deadline and simulates the transaction.
