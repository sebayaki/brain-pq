// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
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
  toHex,
  withRetry,
  zeroHash,
} from 'viem';
import { networkFor } from '../../web/src/network.mjs';
import plan from './mainnet-create2.json' with { type: 'json' };

const alchemyNetworks = {
  ethereum: 'eth-mainnet',
  base: 'base-mainnet',
  arbitrum: 'arb-mainnet',
  optimism: 'opt-mainnet',
  bnb: 'bnb-mainnet',
  robinhood: 'robinhood-mainnet',
  polygon: 'polygon-mainnet',
  avalanche: 'avax-mainnet',
  arc: 'arc-mainnet',
  sepolia: 'eth-sepolia',
};

export function deploymentSettings(network) {
  const envFile = process.env.BRAINPQ_ENV_FILE;
  try {
    process.loadEnvFile(envFile || new URL('../.env', import.meta.url));
  } catch (error) {
    if (envFile || error.code !== 'ENOENT') throw error;
  }
  const key = process.env.ALCHEMY_API_KEY?.trim();
  assert.ok(key, 'Set ALCHEMY_API_KEY in contracts/.env or the environment.');
  const slug = alchemyNetworks[network.key];
  assert.ok(slug, 'No Alchemy endpoint configured for ' + network.name);
  return { chain: network, transport: http(`https://${slug}.g.alchemy.com/v2/${encodeURIComponent(key)}`) };
}

async function artifact(name) {
  const url = new URL(`../out/${name}.sol/${name}.json`, import.meta.url);
  return JSON.parse(await readFile(url, 'utf8'));
}

export async function getDeploymentCode(client, address, receipt) {
  const read = () => client.getCode({ address, blockNumber: receipt?.blockNumber });
  if (receipt?.status !== 'success') return read();
  // An RPC may serve the receipt before all of its nodes can read that block's state.
  try {
    return await withRetry(async () => {
      const code = await read();
      assert.ok(code && code !== '0x', 'Empty code at the deployment block');
      return code;
    }, { retryCount: 5, delay: ({ count }) => 500 * 2 ** count });
  } catch (cause) {
    throw new Error(
      `Transaction ${receipt.transactionHash} succeeded at block ${receipt.blockNumber}, but the RPC could not read the code at ${address} there. Retry verification.`,
      { cause },
    );
  }
}

async function checkedContract(client, name, hash, compiled, args = []) {
  const [receipt, tx] = await Promise.all([
    client.getTransactionReceipt({ hash }),
    client.getTransaction({ hash }),
  ]);
  assert.equal(receipt.status, 'success', name + ' deployment failed');
  const input = encodeDeployData({ abi: compiled.abi, bytecode: compiled.bytecode.object, args });
  const pinned = plan.contracts[name];
  const address = tx.to ? pinned.address : getAddress(receipt.contractAddress);
  if (tx.to) {
    assert.equal(getAddress(tx.to), plan.proxy, name + ' used an unexpected CREATE2 deployer');
    assert.equal(tx.value, 0n, name + ' deployment transferred value');
    assert.equal(keccak256(input), pinned.initCodeHash, name + ' build differs from the pinned init code');
    assert.equal(tx.input, concat([pinned.salt, input]), name + ' salt or constructor data differs');
    assert.equal(getCreate2Address({ from: plan.proxy, salt: pinned.salt, bytecode: input }), address);
    const proxy = await getDeploymentCode(client, plan.proxy, receipt);
    assert.equal(keccak256(proxy), plan.proxyCodeHash, 'CREATE2 deployer runtime differs');
  } else {
    assert.equal(address, getContractAddress({ from: tx.from, nonce: BigInt(tx.nonce) }));
    assert.equal(tx.input, input, name + ' creation bytecode or constructor arguments differ');
  }
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  assert.equal(block.hash, receipt.blockHash, name + ' receipt is outside the canonical chain');
  const code = await getDeploymentCode(client, address, receipt);
  const codeHash = keccak256(code);
  if (tx.to) {
    assert.equal(codeHash, pinned.runtimeCodeHash, name + ' deployed runtime differs');
    return { address, codeHash, block: receipt.blockNumber };
  }
  // Replay constructor arguments, including immutable addresses and the helper runtime.
  // Use the deployment gas limit so state creation has the same budget.
  const expected = args.length
    ? (await client.call({ data: input, gas: tx.gas, blockNumber: receipt.blockNumber })).data
    : compiled.deployedBytecode.object;
  assert.equal(code, expected, name + ' runtime differs from the local build');
  return { address, codeHash, block: receipt.blockNumber };
}

export async function verifyDeployment(client, hashes, chainId) {
  const network = networkFor(chainId);
  assert.equal(await client.getChainId(), network.id, 'RPC chain ID differs from the selected network');
  const [slhBuild, helperBuild, mlBuild, factoryBuild, vaultBuild] = await Promise.all(
    ['SLHDSA128s', 'KeccakHelper', 'MLDSA44', 'BrainPQFactory', 'BrainPQVault'].map(artifact),
  );
  const helperRuntime = '0x' + (await readFile(new URL('../src/vendor/fireblocks/f1600_170.hex', import.meta.url), 'utf8')).trim();
  const [slh, helper] = await Promise.all([
    checkedContract(client, 'SLHDSA128s', hashes[0], slhBuild),
    checkedContract(client, 'KeccakHelper', hashes[1], helperBuild, [helperRuntime]),
  ]);
  const ml = await checkedContract(client, 'MLDSA44', hashes[2], mlBuild, [helper.address]);
  const f = await checkedContract(client, 'BrainPQFactory', hashes[3], factoryBuild, [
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
  const [slhAddress, mlAddress, predicted] = await Promise.all([
    read('slhVerifier'),
    read('mlVerifier'),
    read('predictVault', commitments),
  ]);
  assert.equal(getAddress(slhAddress), slh.address);
  assert.equal(getAddress(mlAddress), ml.address);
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
    chainId,
    factory: f.address,
    slhVerifier: slh.address,
    mlVerifier: ml.address,
    keccakHelper: helper.address,
    helperCodeHash: helper.codeHash,
    factoryCodeHash: f.codeHash,
    slhCodeHash: slh.codeHash,
    mlCodeHash: ml.codeHash,
    vaultCreationCode,
    fromBlock: Number(f.block),
    transactions: { slhVerifier: hashes[0], keccakHelper: hashes[1], mlVerifier: hashes[2], factory: hashes[3] },
  };
}

// Serialize updates from different chains and publish the registry atomically.
export async function publishManifest(manifest) {
  const registry = new URL('../../web/src/deployment.json', import.meta.url);
  const lock = new URL(registry.href + '.lock');
  const temporary = new URL(registry.href + '.' + process.pid + '.tmp');
  const handle = await open(lock, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error('Another manifest update holds the registry lock. Retry verification when it finishes.');
    throw error;
  });
  try {
    const entries = JSON.parse(await readFile(registry, 'utf8'));
    const pinned = plan.contracts;
    const canonical = manifest.factory === pinned.BrainPQFactory.address &&
      manifest.mlVerifier === pinned.MLDSA44.address && manifest.slhVerifier === pinned.SLHDSA128s.address &&
      manifest.keccakHelper === pinned.KeccakHelper.address;
    const current = entries.networks[manifest.chainId];
    assert.ok(canonical || (current && current.factory === manifest.factory), 'Only the pinned infrastructure can be published');
    assert.equal(manifest.vaultCreationCode, entries.vaultCreationCode, 'Vault creation code differs from this release');
    const { vaultCreationCode, ...receipt } = manifest;
    entries.networks[manifest.chainId] = receipt;
    await writeFile(temporary, JSON.stringify(entries, null, 2) + '\n', { flush: true });
    await rename(temporary, registry);
  } finally {
    await handle.close();
    await unlink(lock);
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function verifyFromCommandLine() {
  const [target, ...hashes] = process.argv.slice(2);
  const network = networkFor(target);
  assert.ok(hashes.length === 4 && hashes.every(hash => /^0x[0-9a-f]{64}$/i.test(hash)),
    'Supply the network and the four transaction hashes in order: SLH-DSA, Keccak helper, ML-DSA, factory');
  const client = createPublicClient(deploymentSettings(network));
  const manifest = await verifyDeployment(client, hashes, network.id);
  await publishManifest(manifest);
  console.log('Verified and recorded %s factory %s at block %s.', network.name, manifest.factory, manifest.fromBlock);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifyFromCommandLine().catch(error => {
    console.error(error.shortMessage || error.message.split('\n')[0]);
    process.exitCode = 1;
  });
}
