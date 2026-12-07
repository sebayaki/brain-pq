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

Open `dist/index.html` directly or serve it as a static page. The bundle includes the worker, CSS, images and third-party licenses. No CDN or backend is required. `dist/SHA256SUMS.txt` covers the exact bytes served and downloaded by the console. A reproducible build requires the same source, asset files and package lock.

The **Key generation** screen works with networking disabled. In **Withdraw**, enter the vault address, recipient, asset type, amount, nonce and expiry. Read the decoded instruction before signing and saving the JSON. A connected device can import and verify it without receiving the passphrase. Public RPC calls begin when reading assets or interacting with the chain. Each submitted transaction also requires confirmation from the selected gas payer's wallet.

The repository ships without an official deployment manifest. The UI exposes read-only watchlists and offline signing in this state. Once a canonical deployment is published, its verified release manifest enables prediction, creation and broadcast.

The strength estimate is a local heuristic. See the [derivation profile](derivation.md) for normalization, KDF parameters and interoperability vectors. The license notices are available in the client's protocol guide.
