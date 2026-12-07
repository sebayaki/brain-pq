# Development

| Component | Version |
| --- | --- |
| Solidity | 0.8.39 |
| Foundry | 1.10.1 |
| Node.js | 26.14.0 |

The Solidity project uses Foundry with a Cancun-compatible EVM target and no external Solidity libraries. The browser client bundles noble cryptography, viem and its offline worker using esbuild. Node's built-in test runner exercises the client modules.

## Contract tests

From the repository root, run:

```sh
cd contracts
forge build --sizes
forge test
```

The unit suite checks deterministic deployment, the creation fee, withdrawal authorization and transfers. Test-only verifier doubles let the suite exercise vault behavior independently. Separate cryptographic tests use signatures produced outside Solidity.

The verifier tests also accept reference signatures for several independent keys, including ML-DSA-44 signatures at the hint limit and at both ends of the accepted `z` range. From the repository root, `node contracts/scripts/reference-signatures.mjs` derives every key, message and signing randomness from a fixed SHAKE256 stream, checks each signature with noble and OpenSSL, and reproduces the committed fixtures byte for byte.

## Mainnet fork tests

From `contracts/`, run:

```sh
MAINNET_RPC_URL=https://eth.drpc.org FOUNDRY_PROFILE=fork forge test -vv
```

The fork profile requires an Ethereum archive RPC that serves block **24,000,000**. Supply your own endpoint if the public one is rate limited. A missing or unusable endpoint fails the run. All writes take place in Foundry's local fork.

Four fork scenarios create a vault, check payment to the treasury and exercise ETH, Uniswap V2 swaps into USDC and USDT, a BAYC safe transfer and Gnosis Conditional Tokens ERC-1155 batch receipt and withdrawal. These asset flows use test verifier doubles. A fifth scenario runs a full ETH withdrawal with the two real Solidity verifiers and independently generated OpenSSL signatures.

The same signed ETH withdrawal used **13,036,862 gas** in a standalone transaction on local Anvil with Osaka rules, including intrinsic gas and 12,132 bytes of calldata. This measures one key pair, signature pair and recipient. Signature values, token behavior and recipient contract code can change the cost. The fork test logs the narrower vault-call measurement. Ethereum's [EIP-7825 transaction gas cap](https://eips.ethereum.org/EIPS/eip-7825) is 16,777,216 gas.

## Browser client

From the repository root, run:

```sh
nvm use
npm ci
npm test
npm run build
```

Open `dist/index.html` directly or serve it as a static page. The bundle embeds the worker, CSS, SVG artwork and third-party licenses. **Offline Client** saves the same self-contained HTML. Check its SHA-256 against `dist/SHA256SUMS.txt` after downloading it.

Key recovery works offline. The testnet client reads Sepolia balances through public RPCs. Token discovery runs in the background and queries the public Sepolia Blockscout index. The browser verifies holdings against token contracts. Creation and transfers use the factory identified by the bundled, verified [Sepolia deployment record](../web/src/deployment.json). The [deployment guide](deploy-sepolia.md) explains how to verify the record from receipts and compiler artifacts.

### Sepolia transfer workflow

1. Unlock a deployed BrainPQ vault on a connected device. Choose a holding, enter the recipient and amount, and review the transfer. The client reads the current nonce from the vault and gives the request a one-hour lifetime.
2. Choose **Sign transfer**. The signing worker uses both recovered keys on this device.
3. Choose **Submit with wallet** and select the wallet paying gas. Before broadcasting, the client checks both signatures, vault key commitments, current nonce and expiry. If the withdrawal has expired or the nonce has changed, prepare the transfer again.

A local worker runs zxcvbn with the bundled English and common-password dictionaries. The panel shows estimated classical guesswork and an illustrative duration at one aggregate guess per second. Unsupported scripts and inputs over 128 normalized characters receive qualitative guidance. The quantum example describes an ideal search over uniformly random inputs. The [derivation profile](derivation.md) specifies normalization, KDF parameters and interoperability vectors.

## Release versions

The hosted app and its offline download show the version from `package.json`. The first numbered release is **v1.0.0**.

| Change | When to use it | How to release |
| --- | --- | --- |
| Major | An incompatible change to key derivation, the signature algorithms, or the official contract addresses | Run `npm version major --no-git-tag-version` and commit both package files with the change. |
| Minor | A user-facing feature or layout change | Run `npm version minor --no-git-tag-version` and commit both package files with the change. |
| Patch | A bug fix or small maintenance change | Push to `main`. The Pages workflow increments the patch number automatically. |

The workflow tags each release. Retrying the same release keeps its version.
