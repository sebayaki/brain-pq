# Sepolia deployment

The testnet client trusts the release record in `web/src/deployment.json`. Build from the source revision used for the deployment with Foundry 1.10.1, Solidity 0.8.39 and the checked-in compiler settings.

## Deployed contracts

| Contract | Sepolia address | Deployment transaction |
| --- | --- | --- |
| BrainPQFactory | [0x20bbeda9C78D4E689a5092a69d3571409b0E790a](https://sepolia.etherscan.io/address/0x20bbeda9C78D4E689a5092a69d3571409b0E790a) | [Receipt](https://sepolia.etherscan.io/tx/0x07e8a9fe064e23bcd6c281d0e356bd0a8e0b1a73ad48c41ebc4126624a6fe030) |
| SLH-DSA verifier | [0x4ed7364522BDf8a5aC06eE918209Ef9C230AE8Fa](https://sepolia.etherscan.io/address/0x4ed7364522BDf8a5aC06eE918209Ef9C230AE8Fa) | [Receipt](https://sepolia.etherscan.io/tx/0x02439dc9ca51ffea6a3b168e69a482d0262a0b11512dc38fabd566c105978b48) |
| ML-DSA verifier | [0xd55d1ABc30B1739aE8e1502C2a811D845308b664](https://sepolia.etherscan.io/address/0xd55d1ABc30B1739aE8e1502C2a811D845308b664) | [Receipt](https://sepolia.etherscan.io/tx/0x45a3e915f7eb535ba66e6ec95caeabf8b9452e7ae55ac8aacb286bb20328c58c) |

The factory was created at block **12,289,182**. A [test vault](https://sepolia.etherscan.io/address/0xe7288970bC572f8E02fD37E47441CBc218f920d9) received [1 wei](https://sepolia.etherscan.io/tx/0xd31288266ddb9b7490642a47650af5cb4d6ba8c972146c671722d60f4d8b2d4c) and returned it in a [dual-signature withdrawal](https://sepolia.etherscan.io/tx/0x9ef7bda8534f99339c3287df159f82a18f9f2aa93726d6c791c67c647c39f5c5). That withdrawal used **13,089,112 gas** and advanced the vault nonce from 0 to 1.

## Deploy

Use a dedicated Sepolia deployer and an RPC for chain **11155111**. These commands assume a local Foundry account called `brainpq-sepolia`. Run from `contracts/`. Capture the transaction hash and deployed address from each successful creation.

```sh
export SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
test "$(cast chain-id --rpc-url "$SEPOLIA_RPC_URL")" = 11155111 || exit 1
forge build
forge create src/SLHDSA128s.sol:SLHDSA128s --rpc-url "$SEPOLIA_RPC_URL" --chain 11155111 --account brainpq-sepolia --broadcast
forge create src/MLDSA44.sol:MLDSA44 --rpc-url "$SEPOLIA_RPC_URL" --chain 11155111 --account brainpq-sepolia --broadcast
```

Set `SLH_ADDRESS` and `ML_ADDRESS` from the first two receipts, then deploy the factory.

```sh
forge create src/BrainPQFactory.sol:BrainPQFactory --rpc-url "$SEPOLIA_RPC_URL" --chain 11155111 --account brainpq-sepolia --broadcast --constructor-args "$SLH_ADDRESS" "$ML_ADDRESS"
```

If a submission times out, check its receipt and the deployer's transaction history before continuing. Reuse the addresses of successful deployments.

## Verify and package

From the repository root, install the pinned JavaScript dependencies with `npm ci`. Set `SLH_TX`, `ML_TX` and `FACTORY_TX` to the three public deployment hashes. The verifier needs an RPC that serves the creation blocks and supports contract-creation simulation with `eth_call`.

```sh
node contracts/scripts/verify-sepolia.mjs "$SLH_TX" "$ML_TX" "$FACTORY_TX" > sepolia.candidate.json &&
  mv sepolia.candidate.json web/src/deployment.json
npm test
npm run build
```

The verifier checks each receipt against its canonical block, the contract creation input against the compiler artifact, and the complete deployed runtime against the expected bytes. For the factory it reconstructs the immutable verifier addresses, checks both getters, the 0.01 ETH fee and treasury, and compares the factory's `predictVault` result with an independent CREATE2 calculation using the local vault bytecode. The release record includes the factory's creation block and all three transaction hashes.

The factory's creation fee applies when creating an individual vault. The three initial contract deployments use Sepolia ETH for gas. Transaction receipts are public on [Sepolia Etherscan](https://sepolia.etherscan.io).
