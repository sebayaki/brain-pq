// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { keccak256, toHex, zeroAddress } from 'viem';
import { DEFAULT_NETWORK, NETWORKS, networkFor } from '../src/network.mjs';
import { deploymentFor } from '../src/deployments.mjs';
import release from '../src/deployment.json' with { type: 'json' };
import plan from '../../contracts/scripts/mainnet-create2.json' with { type: 'json' };
import { lookupOwnerVault, predictVault, publicClient, withdrawalDigest } from '../src/chain.mjs';
import { searchVaults } from '../src/vault-search.mjs';
import { assetsForNetwork } from '../src/balances.mjs';
import { panelMarkup } from '../src/panels.mjs';
import { initWorkspace } from '../src/workspace.mjs';

const keys = { slhKeyHash: toHex(1n, { size: 32 }), mlKeyHash: toHex(2n, { size: 32 }) };
const deployment = deploymentFor(1);
const predicted = predictVault(keys, deployment);
const hash = keccak256('0x6000');
const fixture = { ...deployment, factoryCodeHash: hash, slhCodeHash: hash, mlCodeHash: hash, helperCodeHash: hash };
function reader(predict, code = '0x') {
  return {
    getChainId: async () => 1,
    getCode: async ({ address }) => address === predicted ? code : '0x6000',
    readContract: async ({ functionName }) => ({
      ...keys, nonce: 0n, slhVerifier: fixture.slhVerifier, mlVerifier: fixture.mlVerifier, predictVault: predict,
    })[functionName],
  };
}

test('accepts published receipts only for the factory and runtime hashes in this release', (t) => {
  for (const network of NETWORKS) {
    assert.equal(deploymentFor(network.id).factory, plan.contracts.BrainPQFactory.address);
  }
  const manifest = { ...deployment, transactions: { factory: hash } };
  const original = release.networks[1];
  t.after(() => {
    if (original) release.networks[1] = original;
    else delete release.networks[1];
  });
  release.networks[1] = manifest;
  assert.deepEqual(deploymentFor(1).transactions, manifest.transactions);
  for (const stale of [{ factory: zeroAddress }, { mlCodeHash: toHex(0n, { size: 32 }) }]) {
    release.networks[1] = { ...manifest, ...stale };
    assert.throws(() => deploymentFor(1), /pinned infrastructure/);
  }
});

test('holds an undeployed address back until the selected factory reproduces the prediction', async () => {
  assert.deepEqual(await lookupOwnerVault(reader(predicted), keys, fixture), { address: predicted, vault: null });
  await assert.rejects(lookupOwnerVault(reader(zeroAddress), keys, fixture), /addresses differ/);
  await assert.rejects(lookupOwnerVault({ ...reader(predicted), getChainId: async () => 56 }, keys, fixture), /Ethereum mainnet/);
  for (const state of [{ checkingVerification: true }, { connectionError: 'Prediction differs' }, {}]) {
    const html = panelMarkup({ mode: 'owner', address: predicted, ...state });
    assert.ok(!html.includes(predicted));
    assert.doesNotMatch(html, /data-action="(?:copy|create)"/);
  }
  const verified = panelMarkup({ mode: 'owner', address: predicted, absent: true, network: networkFor('bnb') });
  assert.ok(verified.includes(predicted));
  assert.match(verified, /before depositing/);
  assert.ok(verified.indexOf('class="chain-trigger"') < verified.indexOf('data-action="create"'));
});

test('switching networks keeps a watched vault as the target for recovery and retry', async (t) => {
  Object.assign(globalThis, { window: new EventTarget(), document: new EventTarget(), location: { protocol: 'file:' } });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.location;
  });
  const handlers = new Map();
  const root = {
    addEventListener: (type, handler) => handlers.set(type, handler),
    contains: el => !!el, querySelector: () => null, removeAttribute() {}, replaceChildren() {},
  };
  let retried;
  const workspace = initWorkspace({ root, getKeys: () => keys, onUnlock: address => { retried = address; } });
  const target = predictVault({ ...keys, slhKeyHash: hash }, deployment);
  assert.notEqual(target, predicted);
  workspace.openKeys(target);
  for (const next of [networkFor('bnb'), networkFor('ethereum')]) {
    await workspace.changeNetwork(next);
    assert.equal(workspace.network.id, next.id);
    assert.match(root.innerHTML, /data-action="retry-unlock"/);
    assert.doesNotMatch(root.innerHTML, /data-action="(?:create|copy|send)"/);
  }
  handlers.get('click')({ target: { closest: () => ({ dataset: { action: 'retry-unlock' } }) } });
  assert.equal(retried, target);

  workspace.openKeys(predicted);
  await workspace.changeNetwork(networkFor('base'));
  assert.doesNotMatch(root.innerHTML, /data-action="retry-unlock"/);
});

test('routes clients, gas currencies, explorers and withdrawal signatures by chain ID', () => {
  assert.equal(NETWORKS.length, new Set(NETWORKS.map(n => n.id)).size);
  const withdrawal = { kind: 0, token: zeroAddress, recipient: predicted, amount: '1', tokenId: '0', nonce: '0', deadline: '2000000000' };
  const digests = new Set();
  for (const network of NETWORKS) {
    assert.equal(publicClient(network).chain.id, network.id);
    assert.equal(deploymentFor(network.id).chainId, network.id);
    assert.equal(assetsForNetwork(network.id)[0].symbol, network.nativeCurrency.symbol);
    digests.add(withdrawalDigest(predicted, withdrawal, network.id));
  }
  assert.equal(digests.size, NETWORKS.length);
  assert.notEqual(publicClient(DEFAULT_NETWORK), publicClient(networkFor('arc')));
  const bnb = networkFor('bnb');
  const html = panelMarkup({ network: bnb, mode: 'watch', address: predicted, verified: keys, foundChains: [56, 8453],
    rows: [{ kind: 0, balance: 1n, decimals: 18, symbol: 'BNB', contract: null }] });
  assert.match(html, /id="holdings-title">Holdings<\/h2><span class="chain-tag">.*?BNB Chain/s);
  assert.match(html, /BNB balance/);
  assert.match(html, /class="chain-found" data-chain-id="8453"/);
});

test('cross-chain discovery distinguishes empty accounts, unrelated contracts and failed RPCs', async () => {
  const failures = [], matches = [], queried = [];
  await searchVaults({ networks: [networkFor('ethereum'), networkFor('base'), networkFor('arc')], address: predicted,
    signal: new AbortController().signal, found: id => matches.push(id), unavailable: id => failures.push(id),
    clientFor: n => ({
      getCode: async ({address}) => {
        queried.push([n.id, address]);
        if (n.id === 5042) throw Error('RPC timeout');
        if (n.id === 8453 && address === predicted) return '0x6000';
        return undefined;
      }, getChainId: async () => n.id,
    }),
  });
  assert.deepEqual(matches, []);
  assert.deepEqual(failures, [5042]);
  assert.deepEqual(new Set(queried.map(([id]) => id)), new Set([1, 8453, 5042]));
});

test('reports every verified deployment at the same address and flags a wrong-chain RPC', async () => {
  const networks = ['base', 'bnb', 'polygon', 'arbitrum'].map(networkFor);
  for (const query of [{ address: predicted }, { keys }]) {
    const matches = [], failures = [];
    await searchVaults({
      ...query, networks, signal: new AbortController().signal,
      manifestFor: id => ({ ...fixture, chainId: id }),
      clientFor: n => ({
        ...reader(predicted, n.key === 'polygon' ? '0x' : '0x6000'),
        getChainId: async () => n.key === 'arbitrum' ? 1 : n.id,
      }),
      found: id => matches.push(id), unavailable: id => failures.push(id),
    });
    assert.deepEqual(new Set(matches), new Set([8453, 56]));
    assert.deepEqual(failures, [42161]);
  }
});
