// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicClient } from 'viem';
import { checkDeploymentBalance } from '../../contracts/scripts/deploy.mjs';
import { deploymentSettings } from '../../contracts/scripts/verify-deployment.mjs';
import { NETWORKS, networkFor } from '../src/network.mjs';

test('deploys and verifies every target through its Alchemy endpoint with one local key', (t) => {
  const endpoints = {
    1: 'eth-mainnet', 8453: 'base-mainnet', 42161: 'arb-mainnet', 10: 'opt-mainnet',
    56: 'bnb-mainnet', 4663: 'robinhood-mainnet', 137: 'polygon-mainnet',
    43114: 'avax-mainnet', 5042: 'arc-mainnet', 11155111: 'eth-sepolia',
  };
  t.mock.property(process, 'env', { ALCHEMY_API_KEY: 'test/key', ETHEREUM_RPC_URL: 'https://unused.invalid' });
  t.mock.method(process, 'loadEnvFile', (file) => {
    assert.equal(file.href, new URL('../../contracts/.env', import.meta.url).href);
  });
  for (const network of NETWORKS) {
    const client = createPublicClient(deploymentSettings(network));
    assert.equal(client.chain.id, network.id);
    assert.equal(client.transport.url, `https://${endpoints[network.id]}.g.alchemy.com/v2/test%2Fkey`);
  }
});

test('requires an Alchemy key and honors an explicit deployment env file', (t) => {
  t.mock.property(process, 'env', { BRAINPQ_ENV_FILE: 'alternate.env', ALCHEMY_API_KEY: ' ' });
  t.mock.method(process, 'loadEnvFile', (file) => assert.equal(file, 'alternate.env'));
  assert.throws(() => deploymentSettings(networkFor('ethereum')), /Set ALCHEMY_API_KEY/);
});

test('explains underfunded deployments using the signed fee cap and pending native balance', async () => {
  const address = '0x0000000000000000000000000000000000000001';
  let balance = 0n;
  const client = {
    chain: networkFor('sepolia'),
    getBalance: async (request) => {
      assert.deepEqual(request, { address, blockTag: 'pending' });
      return balance;
    },
  };
  const tx = { gas: 2_000_000n, maxFeePerGas: 1_000_000_000n };
  await assert.rejects(checkDeploymentBalance(client, address, tx), (error) => {
    assert.ok(error.message.includes(address + ' has 0 ETH'));
    assert.ok(error.message.includes('at least 0.002 ETH'));
    assert.ok(error.message.includes('npm run deploy -- sepolia'));
    return true;
  });
  balance = tx.gas * tx.maxFeePerGas;
  await checkDeploymentBalance(client, address, tx);
  client.chain = networkFor('bnb');
  await assert.rejects(checkDeploymentBalance(client, address, { gas: tx.gas, gasPrice: 2n * tx.maxFeePerGas }), /at least 0\.004 BNB/);
});
