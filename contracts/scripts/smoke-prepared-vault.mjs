// SPDX-License-Identifier: MIT
// Run against a disposable Anvil instance on loopback. All signing seeds are public test vectors.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import {
  bytesToHex, createPublicClient, createWalletClient, encodeDeployData, getAddress,
  hexToBytes, http, keccak256, zeroAddress,
} from 'viem';
import { networkFor, transactionGas } from '../../web/src/network.mjs';
import { verifyDeployment } from './verify-deployment.mjs';
import {
  createVault, makeSignedWithdrawal, submitWithdrawal, withdrawalDigest,
} from '../../web/src/chain.mjs';
import { mlKeyCommitment } from '../../web/src/prepared-ml-key.mjs';

const port = Number(process.argv[2] ?? 8545);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Supply a loopback port');
const chain = networkFor(process.argv[3] ?? 'sepolia');
const settings = { chain, transport: http('http://127.0.0.1:' + port) };
const client = createPublicClient(settings);
const wallet = createWalletClient(settings);
assert.match(await client.request({ method: 'web3_clientVersion' }), /anvil/i);
assert.equal(await client.getChainId(), chain.id);
const [account, recipient] = await wallet.getAddresses();
const provider = {
  request: (args) => wallet.request(args.method === 'eth_requestAccounts' ? { method: 'eth_accounts' } : args),
};

async function deploy(name, args = []) {
  const path = new URL(`../out/${name}.sol/${name}.json`, import.meta.url);
  const { abi, bytecode } = JSON.parse(await readFile(path, 'utf8'));
  const data = encodeDeployData({ abi, bytecode: bytecode.object, args });
  const gas = transactionGas(await client.estimateGas({ account, data }), chain.id);
  const hash = await wallet.sendTransaction({ account, data, gas });
  const receipt = await client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success');
  return { hash, address: getAddress(receipt.contractAddress) };
}

const helperPath = new URL('../src/vendor/fireblocks/f1600_170.hex', import.meta.url);
const slhVerifier = await deploy('SLHDSA128s');
const helper = await deploy('KeccakHelper', ['0x' + (await readFile(helperPath, 'utf8')).trim()]);
const mlVerifier = await deploy('MLDSA44', [helper.address]);
const factory = await deploy('BrainPQFactory', [slhVerifier.address, mlVerifier.address]);
const manifest = await verifyDeployment(client, [slhVerifier.hash, helper.hash, mlVerifier.hash, factory.hash], chain.id);
assert.equal(manifest.keccakHelper, helper.address);

const slh = slh_dsa_sha2_128s.keygen(new Uint8Array(48).fill(8));
const ml = ml_dsa44.keygen(new Uint8Array(32).fill(13));
const slhKey = bytesToHex(slh.publicKey);
const mlKey = bytesToHex(ml.publicKey);
const keys = { slhKey, mlKey, slhKeyHash: keccak256(slhKey), mlKeyHash: mlKeyCommitment(mlKey) };
const vault = await createVault(client, provider, keys, manifest);
const creation = await client.getTransactionReceipt({ hash: vault.hash });
assert.equal((await client.getTransaction({ hash: vault.hash })).value, 0n);
console.log('Vault creation gas', creation.gasUsed.toString());

const deposit = await wallet.sendTransaction({ account, to: vault.address, value: 2n });
await client.waitForTransactionReceipt({ hash: deposit });
const deadline = String((await client.getBlock()).timestamp + 3600n);
for (const nonce of [0, 1]) {
  const withdrawal = { kind: 0, token: zeroAddress, recipient, amount: '1', tokenId: '0', nonce: String(nonce), deadline };
  const digest = hexToBytes(withdrawalDigest(vault.address, withdrawal, chain.id));
  const proofs = {
    slhKey, mlKey,
    slhSignature: bytesToHex(slh_dsa_sha2_128s.sign(digest, slh.secretKey)),
    mlSignature: bytesToHex(ml_dsa44.sign(digest, ml.secretKey)),
  };
  const signed = makeSignedWithdrawal(vault.address, withdrawal, proofs, chain.id);
  const hash = await submitWithdrawal(client, provider, signed, manifest);
  const receipt = await client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success');
  assert.equal(await client.getBalance({ address: vault.address }), BigInt(1 - nonce));
  assert.ok(receipt.gasUsed < 5_000_000n, 'Withdrawal exceeds the benchmark budget');
  console.log('Withdrawal %d gas %s', nonce + 1, receipt.gasUsed.toString());
}
