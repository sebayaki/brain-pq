# Development

| Component | Version |
| --- | --- |
| Solidity | 0.8.39 |
| Foundry | 1.10.1 |
| Node.js | 26.14.0 |

The Solidity project uses Foundry with a Cancun-compatible EVM target and no external Solidity libraries. The web module uses browser APIs and Node's built-in test runner. No npm install step is required.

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

## Browser module

From the repository root:

```sh
nvm use
node --test web/test/*.test.mjs
```

```js
import { readMainnetBalances } from './web/src/balances.mjs';

const { blockNumber, balances } = await readMainnetBalances(provider, address);
```

Pass an EIP-1193 provider and a 20-byte address. Balances are integers in base units. Each result includes decimal precision. An unavailable asset returns a null balance and an error, while a successful read of an empty balance returns `0n`.
