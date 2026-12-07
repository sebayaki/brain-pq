# Vault protocol

BrainPQ is designed for Ethereum mainnet (chain ID 1). The contracts also run on local chains and forks for testing. Production clients must identify the official factory by chain and address from a project release. The treasury is a separate address. There is no official deployment yet.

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

The planned client will stretch the passphrase and optional email salt locally. Both keys ultimately depend on the same inputs. The guesswork estimate will count an email only when the user explicitly marks it private. Losing either required input can prevent recovery. The derivation format still needs published test vectors before anyone relies on it.

The balance reader queries ETH, USDC, USDT and DAI at one mainnet block height. Other token discovery is planned through receipt logs and per-vault manual entries stored locally. Receiver callbacks acknowledge safe NFT transfers without keeping an inventory in vault storage.
