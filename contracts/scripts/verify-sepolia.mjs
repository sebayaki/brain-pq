// SPDX-License-Identifier: BUSL-1.1
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  concat,
  createPublicClient,
  encodeAbiParameters,
  encodeDeployData,
  getAddress,
  getContractAddress,
  getCreate2Address,
  http,
  keccak256,
  parseEther,
  toHex,
  zeroHash,
} from 'viem';
import { sepolia } from 'viem/chains';

async function artifact(name) {
  const url = new URL(`../out/${name}.sol/${name}.json`, import.meta.url);
  return JSON.parse(await readFile(url, 'utf8'));
}

async function checkedContract(client, name, hash, compiled, args = []) {
  const [receipt, tx] = await Promise.all([
    client.getTransactionReceipt({ hash }),
    client.getTransaction({ hash }),
  ]);
  assert.equal(receipt.status, 'success', name + ' deployment failed');
  assert.equal(tx.to, null, name + ' must be a direct contract creation');
  assert.equal(
    getAddress(receipt.contractAddress),
    getContractAddress({ from: tx.from, nonce: BigInt(tx.nonce) }),
  );
  const input = encodeDeployData({ abi: compiled.abi, bytecode: compiled.bytecode.object, args });
  assert.equal(tx.input, input, name + ' creation bytecode or constructor arguments differ');
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  assert.equal(block.hash, receipt.blockHash, name + ' receipt is outside the canonical chain');
  const address = getAddress(receipt.contractAddress);
  const code = await client.getCode({ address, blockNumber: receipt.blockNumber });
  // The factory has immutable verifier addresses. Simulate its constructor to obtain
  // the complete expected runtime with those exact addresses embedded.
  const expected = args.length
    ? (await client.call({ data: input, blockNumber: receipt.blockNumber })).data
    : compiled.deployedBytecode.object;
  assert.ok(code && expected && code !== '0x', name + ' has no runtime code');
  assert.equal(code, expected, name + ' runtime differs from the local build');
  return { address, codeHash: keccak256(code), block: receipt.blockNumber };
}

export async function verifySepoliaDeployment(client, hashes) {
  assert.equal(await client.getChainId(), sepolia.id, 'Select Ethereum Sepolia');
  const [slhBuild, mlBuild, factoryBuild, vaultBuild] = await Promise.all(
    ['SLHDSA128s', 'MLDSA44', 'BrainPQFactory', 'BrainPQVault'].map(artifact),
  );
  const [slh, ml] = await Promise.all([
    checkedContract(client, 'SLH-DSA verifier', hashes[0], slhBuild),
    checkedContract(client, 'ML-DSA verifier', hashes[1], mlBuild),
  ]);
  const f = await checkedContract(client, 'Factory', hashes[2], factoryBuild, [
    slh.address,
    ml.address,
  ]);
  const read = (functionName, args) =>
    client.readContract({
      address: f.address,
      abi: factoryBuild.abi,
      functionName,
      args,
      blockNumber: f.block,
    });
  const commitments = [toHex(1n, { size: 32 }), toHex(2n, { size: 32 })];
  const [slhAddress, mlAddress, fee, treasury, predicted] = await Promise.all([
    read('slhVerifier'),
    read('mlVerifier'),
    read('CREATION_FEE'),
    read('TREASURY'),
    read('predictVault', commitments),
  ]);
  assert.equal(getAddress(slhAddress), slh.address);
  assert.equal(getAddress(mlAddress), ml.address);
  assert.equal(fee, parseEther('0.01'));
  assert.equal(getAddress(treasury), '0x504326f3Dc9b4dE9191D34144b5280Cf4Eb8EC97');
  const vaultCreationCode = vaultBuild.bytecode.object;
  const args = encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'bytes32' }, { type: 'bytes32' }],
    [slh.address, ml.address, ...commitments],
  );
  assert.equal(
    getAddress(predicted),
    getCreate2Address({
      from: f.address,
      salt: zeroHash,
      bytecode: concat([vaultCreationCode, args]),
    }),
    'Factory address prediction differs from the release build',
  );
  return {
    chainId: sepolia.id,
    factory: f.address,
    slhVerifier: slh.address,
    mlVerifier: ml.address,
    factoryCodeHash: f.codeHash,
    slhCodeHash: slh.codeHash,
    mlCodeHash: ml.codeHash,
    vaultCreationCode,
    fromBlock: Number(f.block),
    transactions: { slhVerifier: hashes[0], mlVerifier: hashes[1], factory: hashes[2] },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hashes = process.argv.slice(2);
  assert.ok(
    hashes.length === 3 && hashes.every((hash) => /^0x[0-9a-f]{64}$/i.test(hash)),
    'Supply three deployment transaction hashes in order: SLH-DSA, ML-DSA, factory',
  );
  const client = createPublicClient({
    chain: sepolia,
    transport: http(process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'),
  });
  const manifest = await verifySepoliaDeployment(client, hashes);
  console.log(JSON.stringify(manifest, null, 2));
}
