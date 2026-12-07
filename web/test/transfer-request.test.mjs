// SPDX-License-Identifier: BUSL-1.1
import assert from 'node:assert/strict';
import test from 'node:test';
import { getAddress, keccak256 } from 'viem';
import { MAINNET_ASSETS } from '../src/balances.mjs';
import { CREATION_FEE, TREASURY, predictVault, withdrawalDigest } from '../src/chain.mjs';
import {
  authorizeTransferRequest,
  describeTransferAmount,
  parseTransferRequest,
  prepareTransferRequest,
} from '../src/transfer-request.mjs';

const address = (suffix) => getAddress('0x' + suffix.padStart(40, '0'));
const codeHash = keccak256('0x6010');
const deployment = {
  chainId: 1,
  factory: address('1'),
  slhVerifier: address('2'),
  mlVerifier: address('3'),
  factoryCodeHash: codeHash,
  slhCodeHash: codeHash,
  mlCodeHash: codeHash,
  vaultCreationCode: '0x6000',
};
const keys = { slhKeyHash: keccak256('0x11'), mlKeyHash: keccak256('0x22') };
const vault = predictVault(keys, deployment);
const recipient = address('10');
const now = 1_900_000_000_000;
const eth = { ...MAINNET_ASSETS[0], balance: 10n ** 18n };
const usdc = { ...MAINNET_ASSETS[1], balance: 10n ** 10n };

function client(nonce = 7n) {
  const values = {
    CREATION_FEE,
    TREASURY,
    nonce,
    ...keys,
    predictVault: vault,
    slhVerifier: deployment.slhVerifier,
    mlVerifier: deployment.mlVerifier,
  };
  return {
    getChainId: async () => 1,
    getCode: async () => '0x6010',
    readContract: async ({ functionName }) => values[functionName],
  };
}
const prepare = (asset = eth, amount = '0.01') =>
  prepareTransferRequest(client(), { vault, asset, amount, recipient }, deployment, now);

test('prepares from a verified deployed vault and round-trips an offline request', async () => {
  const request = await prepare();
  assert.equal(request.withdrawal.nonce, '7');
  assert.equal(request.withdrawal.deadline, '1900003600');
  assert.equal(describeTransferAmount(request.withdrawal), '0.01 ETH');
  assert.deepEqual(
    authorizeTransferRequest(JSON.stringify(request), keys, deployment, now + 2000),
    request,
  );
  const next = await prepareTransferRequest(
    client(8n),
    { vault, asset: eth, amount: '0.01', recipient },
    deployment,
    now,
  );
  assert.equal(next.withdrawal.nonce, '8');
  assert.notEqual(next.digest, request.digest);
  await assert.rejects(
    prepareTransferRequest(
      client(),
      { vault: address('abc'), asset: eth, recipient, amount: '1' },
      deployment,
      now,
    ),
    /does not belong/,
  );
});

test('requires canonical provenance, matching signing keys, digest and a valid deadline', async () => {
  const request = await prepare();
  assert.throws(
    () => parseTransferRequest(request, { ...deployment, chainId: 11155111 }, now),
    /Sepolia/,
  );
  assert.throws(
    () =>
      parseTransferRequest(
        { ...request, chainId: 11155111 },
        { ...deployment, chainId: 11155111 },
        now,
      ),
    /digest/,
  );
  const wrong = { ...keys, mlKeyHash: keccak256('0x23') };
  const otherVault = predictVault(wrong, deployment);
  assert.throws(() => authorizeTransferRequest(request, wrong, deployment, now), /different vault/);
  assert.throws(
    () => parseTransferRequest({ ...request, ...wrong }, deployment, now),
    /vault address/,
  );
  assert.throws(
    () =>
      parseTransferRequest(
        {
          ...request,
          vault: otherVault,
          digest: withdrawalDigest(otherVault, request.withdrawal, deployment.chainId),
        },
        deployment,
        now,
      ),
    /vault address/,
  );
  assert.throws(
    () => parseTransferRequest(request, { ...deployment, factory: address('aaa') }, now),
    /vault address/,
  );
  assert.throws(
    () =>
      parseTransferRequest(
        { ...request, withdrawal: { ...request.withdrawal, amount: '2' } },
        deployment,
        now,
      ),
    /digest/,
  );
  assert.throws(() => parseTransferRequest(request, deployment, now + 3_600_000), /expired/);
  const extended = { ...request.withdrawal, deadline: '1900003601' };
  assert.throws(
    () =>
      parseTransferRequest(
        {
          ...request,
          withdrawal: extended,
          digest: withdrawalDigest(vault, extended, deployment.chainId),
        },
        deployment,
        now,
      ),
    /one-hour/,
  );
  assert.throws(() => parseTransferRequest(request, null), /not been released/);
  await assert.rejects(
    prepareTransferRequest(null, { vault, asset: eth, recipient, amount: '1' }, null),
    /not been released/,
  );
});

test('rejects additional metadata, incorrect version, unsafe numeric inputs and oversized documents', async () => {
  const request = await prepare();
  for (const invalid of [
    { ...request, symbol: 'ETH' },
    { ...request, format: 'other' },
    { ...request, chainId: 5 },
    { ...request, withdrawal: { ...request.withdrawal, decimals: 18 } },
    { ...request, withdrawal: { ...request.withdrawal, amount: Number.MAX_SAFE_INTEGER + 1 } },
  ])
    assert.throws(
      () => parseTransferRequest(invalid, deployment, now),
      /transfer request for Ethereum mainnet/,
    );
  assert.throws(() => parseTransferRequest(' '.repeat(4097), deployment, now), /too large/);
});

test('keeps amounts exact, binds token identity and uses trusted metadata for review', async () => {
  const stable = await prepare({ ...usdc, decimals: 18, symbol: 'XYZ' }, '1.000001');
  assert.equal(stable.withdrawal.amount, '1000001');
  assert.equal(describeTransferAmount(stable.withdrawal, deployment.chainId), '1.000001 USDC');
  const token = { ...usdc, contract: address('ace'), kind: 1, decimals: 2, symbol: 'ETH' };
  const fractional = await prepare(token, '.01');
  assert.equal(fractional.withdrawal.amount, '1');
  assert.equal(describeTransferAmount(fractional.withdrawal), '1 base unit');
  for (const amount of ['1.0000001', '1e2', '-1', '0', '1000000000']) {
    await assert.rejects(prepare(usdc, amount));
  }
  const raw = { ...token, decimals: null };
  assert.equal((await prepare(raw, '42')).withdrawal.amount, '42');
  await assert.rejects(prepare(raw, '.01'), /whole number/);
});

test('selects the NFT token ID and transfers exact whole quantities', async () => {
  const collection = { contract: address('abc'), tokenId: '987654321', decimals: 0, balance: 3n };
  const nft = await prepare({ ...collection, kind: 2, balance: 1n }, '');
  assert.equal(nft.withdrawal.amount, '1');
  assert.equal(nft.withdrawal.tokenId, collection.tokenId);
  assert.equal(describeTransferAmount(nft.withdrawal), '1 NFT');
  const item = await prepare({ ...collection, kind: 3 }, '2');
  assert.equal(item.withdrawal.amount, '2');
  assert.equal(describeTransferAmount(item.withdrawal), '2 units');
  await assert.rejects(prepare({ ...collection, kind: 3 }, '1.1'), /whole number/);
  await assert.rejects(prepare({ ...collection, kind: 3 }, '4'), /exceeds/);
});
