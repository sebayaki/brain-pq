// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { concat, createPublicClient, createWalletClient, encodeDeployData, getAddress, getCreate2Address, http, keccak256, parseTransaction, recoverTransactionAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrum, arc, avalanche, base, bsc, mainnet, optimism, polygon, robinhood, sepolia } from 'viem/chains';
import plan from './mainnet-create2.json' with { type: 'json' };

const networks = new Map([
  ['ethereum', [mainnet, 'https://ethereum-rpc.publicnode.com']],
  ['sepolia', [sepolia, 'https://ethereum-sepolia-rpc.publicnode.com']],
  ['base', [base]],
  ['arbitrum', [arbitrum]],
  ['optimism', [optimism]],
  ['bnb', [bsc, 'https://bsc-dataseed.bnbchain.org']],
  ['robinhood', [robinhood]],
  ['polygon', [polygon, 'https://polygon-bor-rpc.publicnode.com']],
  ['avalanche', [avalanche]],
  ['arc', [arc]],
]);
const contracts = fileURLToPath(new URL('../', import.meta.url));

async function buildPlan() {
  execFileSync('forge', ['build', '--skip', 'test', '--quiet'], { cwd: contracts, stdio: 'inherit' });
  const helperRuntime = '0x' + (await readFile(join(contracts, 'src/vendor/fireblocks/f1600_170.hex'), 'utf8')).trim();
  const { SLHDSA128s, KeccakHelper, MLDSA44 } = plan.contracts;
  const constructors = [
    ['SLHDSA128s', []],
    ['KeccakHelper', [helperRuntime]],
    ['MLDSA44', [KeccakHelper.address]],
    ['BrainPQFactory', [SLHDSA128s.address, MLDSA44.address]],
  ];
  return Promise.all(constructors.map(async ([name, args]) => {
    const { abi, bytecode } = JSON.parse(await readFile(join(contracts, 'out', name + '.sol', name + '.json'), 'utf8'));
    const init = encodeDeployData({ abi, bytecode: bytecode.object, args });
    const entry = plan.contracts[name];
    assert.equal(keccak256(init), entry.initCodeHash, name + ' build differs from the pinned init code');
    assert.equal(getCreate2Address({ from: plan.proxy, salt: entry.salt, bytecode: init }), entry.address);
    return { ...entry, name, data: concat([entry.salt, init]) };
  }));
}

async function deploy() {
  const [target, ...extra] = process.argv.slice(2);
  assert.ok(networks.has(target) && extra.length === 0, 'Choose one network: ' + [...networks.keys()].join(', '));
  const [chain, defaultUrl] = networks.get(target);
  const envFile = process.env.BRAINPQ_ENV_FILE;
  try {
    process.loadEnvFile(envFile || join(contracts, '../.env'));
  } catch (error) {
    if (envFile || error.code !== 'ENOENT') throw error;
  }
  const key = process.env.TEST_PRIVATE_KEY?.replace(/^0x/i, '');
  delete process.env.TEST_PRIVATE_KEY;
  const steps = await buildPlan();
  const rpc = process.env[target.toUpperCase() + '_RPC_URL'] || defaultUrl || chain.rpcUrls.default.http[0];
  const settings = { chain, transport: http(rpc) };
  const client = createPublicClient(settings);
  assert.equal(await client.getChainId(), chain.id, 'RPC chain ID does not match ' + chain.name);
  const verifiedCode = async (address, expectedHash) => {
    const code = await client.getCode({ address });
    if (!code || code === '0x') return false;
    assert.equal(keccak256(code), expectedHash, 'Unexpected runtime at ' + address);
    return true;
  };
  assert.ok(await verifiedCode(plan.proxy, plan.proxyCodeHash), 'Canonical CREATE2 deployer is missing');
  // Check the entire build and every occupied address before the first transaction.
  const existing = await Promise.all(steps.map(step => verifiedCode(step.address, step.runtimeCodeHash)));
  const records = join(contracts, 'deployments', target);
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
    if (existing[index] || await verifiedCode(step.address, step.runtimeCodeHash)) {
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
    if (!record || previous?.blockHash) {
      const call = { account: wallet.account.address, to: plan.proxy, data: step.data };
      const result = await client.call(call);
      assert.equal(getAddress(result.data), step.address, 'CREATE2 simulation returned an unexpected address');
      const gas = await client.estimateGas(call);
      const request = await wallet.prepareTransactionRequest({ to: plan.proxy, data: step.data, gas: (gas * 110n + 99n) / 100n });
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
    console.log('%s · %s', step.name, hash);
    if (!previous) {
      try {
        assert.equal(await wallet.sendRawTransaction({ serializedTransaction: raw }), hash);
      } catch (error) {
        if (!await lookup(hash)) throw error;
      }
    }
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 300_000 });
    // Another sender may have deployed identical code while our transaction was pending.
    assert.ok(await verifiedCode(step.address, step.runtimeCodeHash), step.name + ' did not deploy: ' + receipt.transactionHash);
    console.log('%s verified at %s', step.name, step.address);
  }
  console.log('%s · BrainPQFactory %s', chain.name, plan.contracts.BrainPQFactory.address);
}

deploy().catch(error => {
  // The full RPC error can include credentials in the URL or a signed transaction.
  console.error(error.shortMessage || error.message.split('\n')[0]);
  process.exitCode = 1;
});
