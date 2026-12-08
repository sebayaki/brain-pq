// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { concat, createPublicClient, createWalletClient, encodeDeployData, formatUnits, getAddress, getCreate2Address, keccak256, parseTransaction, recoverTransactionAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { networkFor, transactionGas } from '../../web/src/network.mjs';
import release from '../../web/src/deployment.json' with { type: 'json' };
import plan from './mainnet-create2.json' with { type: 'json' };
import { deploymentSettings, getDeploymentCode, publishManifest, readArtifact, verifyDeployment } from './verify-deployment.mjs';

const contracts = fileURLToPath(new URL('../', import.meta.url));

export async function checkDeploymentBalance(client, address, tx) {
  const chain = client.chain;
  // The CREATE2 deployment sends no value. The node checks gas affordability at the signed cap.
  const required = tx.gas * (tx.maxFeePerGas ?? tx.gasPrice ?? 0n);
  const balance = await client.getBalance({ address, blockTag: 'pending' });
  if (balance < required) {
    const amount = (wei) => `${formatUnits(wei, chain.nativeCurrency.decimals)} ${chain.nativeCurrency.symbol}`;
    throw new Error(
      `Insufficient gas funds on ${chain.name}. Deployer ${address} has ${amount(balance)}. ` +
      `This step needs a balance of at least ${amount(required)} at its signed fee cap. ` +
      `Fund the address and rerun npm run deploy:contract -- ${chain.key}.`,
    );
  }
}

async function buildPlan() {
  execFileSync('forge', ['build', '--skip', 'test', '--quiet'], { cwd: contracts, stdio: 'inherit' });
  const vault = await readArtifact('BrainPQVault');
  assert.ok(release.vaultCreationCode === vault.bytecode.object, 'The client registry does not match the compiled vault. Use the registry from this release.');
  const helperRuntime = '0x' + (await readFile(join(contracts, 'src/vendor/fireblocks/f1600_170.hex'), 'utf8')).trim();
  const { SLHDSA128s, KeccakHelper, MLDSA44 } = plan.contracts;
  const constructors = [
    ['SLHDSA128s', []],
    ['KeccakHelper', [helperRuntime]],
    ['MLDSA44', [KeccakHelper.address]],
    ['BrainPQFactory', [SLHDSA128s.address, MLDSA44.address]],
  ];
  return Promise.all(constructors.map(async ([name, args]) => {
    const { abi, bytecode } = await readArtifact(name);
    const init = encodeDeployData({ abi, bytecode: bytecode.object, args });
    const entry = plan.contracts[name];
    assert.equal(keccak256(init), entry.initCodeHash, name + ' build differs from the pinned init code');
    assert.equal(getCreate2Address({ from: plan.proxy, salt: entry.salt, bytecode: init }), entry.address);
    return { ...entry, name, data: concat([entry.salt, init]) };
  }));
}

export async function matchesDeployment(client, step, receipt) {
  const code = await getDeploymentCode(client, step.address, receipt);
  if (!code || code === '0x') return false;
  assert.equal(keccak256(code), step.runtimeCodeHash, 'Unexpected runtime at ' + step.address);
  return true;
}

async function deploy() {
  const [target, ...extra] = process.argv.slice(2);
  assert.ok(!extra.length, 'Choose one deployment network');
  const chain = networkFor(target);
  const settings = deploymentSettings(chain);
  const key = process.env.TEST_PRIVATE_KEY?.replace(/^0x/i, '');
  delete process.env.TEST_PRIVATE_KEY;
  const steps = await buildPlan();
  const client = createPublicClient(settings);
  assert.equal(await client.getChainId(), chain.id, 'RPC chain ID does not match ' + chain.name);
  assert.ok(await matchesDeployment(client, { address: plan.proxy, runtimeCodeHash: plan.proxyCodeHash }), 'Canonical CREATE2 deployer is missing');
  // Check the entire build and every occupied address before the first transaction.
  const existing = await Promise.all(steps.map(step => matchesDeployment(client, step)));
  const records = join(contracts, 'deployments', target, plan.contracts.BrainPQFactory.address);
  let wallet;
  if (existing.includes(false)) {
    assert.ok(key && /^[0-9a-f]{64}$/i.test(key), 'Set TEST_PRIVATE_KEY to a 32-byte Ethereum private key in .env');
    let account;
    try {
      account = privateKeyToAccount('0x' + key);
    } catch {
      throw new Error('TEST_PRIVATE_KEY is not a valid Ethereum private key');
    }
    wallet = createWalletClient({ ...settings, account });
    await mkdir(records, { recursive: true, mode: 0o700 });
    console.log('%s (%s) · deployer %s · gas in %s', chain.name, chain.id, account.address, chain.nativeCurrency.symbol);
  }
  for (const [index, step] of steps.entries()) {
    if (existing[index] || await matchesDeployment(client, step)) {
      console.log('%s already verified at %s', step.name, step.address);
      continue;
    }
    const path = join(records, step.name + '.json');
    let record;
    try {
      record = JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const lookup = hash => client.request({ method: 'eth_getTransactionByHash', params: [hash] });
    let previous = record && await lookup(record.hash);
    if (previous?.blockHash) {
      const receipt = await client.getTransactionReceipt({ hash: record.hash });
      if (await matchesDeployment(client, step, receipt)) {
        console.log('%s already verified at %s', step.name, step.address);
        continue;
      }
    }
    if (!record || previous?.blockHash) {
      const call = { account: wallet.account.address, to: plan.proxy, data: step.data };
      const result = await client.call(call);
      assert.equal(getAddress(result.data), step.address, 'CREATE2 simulation returned an unexpected address');
      const gas = transactionGas(await client.estimateGas(call), chain.id);
      const request = await wallet.prepareTransactionRequest({ to: plan.proxy, data: step.data, gas });
      assert.ok(!previous || request.nonce > Number(BigInt(previous.nonce)), 'RPC nonce is stale; retry after the next block');
      const raw = await wallet.signTransaction(request);
      record = { chainId: chain.id, address: step.address, hash: keccak256(raw), raw };
      // Save before RPC submission, including when a node might accept a transaction and then time out.
      const temporary = path + '.' + process.pid + '.tmp';
      await writeFile(temporary, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flush: true });
      await rename(temporary, path);
      previous = null;
    }
    const { raw, hash } = record;
    const tx = parseTransaction(raw);
    assert.ok(tx.chainId === chain.id && getAddress(tx.to) === plan.proxy && tx.data === step.data && !tx.value,
      'Saved transaction does not match the deployment');
    assert.equal(await recoverTransactionAddress({ serializedTransaction: raw }), wallet.account.address, 'Use the original deployment account to resume');
    assert.equal(keccak256(raw), hash, 'Saved transaction hash differs');
    if (!previous) {
      await checkDeploymentBalance(client, wallet.account.address, tx);
      console.log('Submitting %s · %s', step.name, hash);
      try {
        assert.equal(await wallet.sendRawTransaction({ serializedTransaction: raw }), hash);
      } catch (error) {
        if (!await lookup(hash)) throw error;
      }
    } else {
      console.log('Pending %s · %s', step.name, hash);
    }
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 300_000 });
    // Another sender may have deployed identical code while our transaction was pending.
    assert.ok(await matchesDeployment(client, step, receipt), step.name + ' transaction reverted: ' + receipt.transactionHash);
    console.log('%s confirmed at %s · %s', step.name, step.address, receipt.transactionHash);
  }
  // An independent deployment may already occupy a pinned address. Require its original
  // successful receipt before publishing the chain to the client.
  const hashes = [];
  for (const step of steps) {
    try {
      const record = JSON.parse(await readFile(join(records, step.name + '.json'), 'utf8'));
      hashes.push(record.hash);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      break;
    }
  }
  if (hashes.length === steps.length) {
    await publishManifest(await verifyDeployment(client, hashes, chain.id));
  } else {
    console.log('Supply the four original deployment hashes to npm run verify:deployment -- ' + target + ' to publish the manifest.');
  }
  console.log('%s · BrainPQFactory %s', chain.name, plan.contracts.BrainPQFactory.address);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  deploy().catch(error => {
    // The full RPC error can include credentials in the URL or a signed transaction.
    console.error(error.shortMessage || error.message.split('\n')[0]);
    process.exitCode = 1;
  });
}
