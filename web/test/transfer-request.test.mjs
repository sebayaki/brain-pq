// SPDX-License-Identifier: BUSL-1.1
import assert from 'node:assert/strict';
import test from 'node:test';
import { getAddress, keccak256 } from 'viem';
import { MAINNET_ASSETS } from '../src/balances.mjs';
import { CREATION_FEE, TREASURY, predictVault, withdrawalDigest } from '../src/chain.mjs';
import {
  authorizeTransferRequest,
  describeTransferAmount,
  prepareTransferRequest,
} from '../src/transfer-request.mjs';

const address = (suffix) => getAddress('0x' + suffix.padStart(40, '0'));
const codeHash = keccak256('0x6010');
const deployment = {
  chainId: 1,
  factory: address('1'),
  slhVerifier: address('2'),
  mlVerifier: address('3'),
  keccakHelper: address('4'),
  helperCodeHash: codeHash,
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

test('prepares and authorizes a withdrawal from a verified deployed vault', async () => {
  const request = await prepare();
  assert.equal(request.withdrawal.nonce, '7');
  assert.equal(request.withdrawal.deadline, '1900003600');
  assert.equal(describeTransferAmount(request.withdrawal), '0.01 ETH');
  assert.equal(authorizeTransferRequest(request, keys, deployment, now + 2000), request);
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

test('binds both keys and the reviewed transfer to the official vault until expiry', async () => {
  const request = await prepare();
  const authorize = (transfer, target = deployment, timestamp = now) =>
    authorizeTransferRequest(transfer, keys, target, timestamp);
  const sepolia = { ...deployment, chainId: 11155111 };
  assert.throws(() => authorize(request, sepolia), /Sepolia/);
  assert.throws(() => authorize({ ...request, chainId: sepolia.chainId }, sepolia), /digest/);
  for (const key of ['slhKeyHash', 'mlKeyHash']) {
    const wrong = { ...keys, [key]: keccak256('0x23') };
    assert.throws(
      () => authorizeTransferRequest(request, wrong, deployment, now),
      /different vault/,
    );
  }
  assert.throws(
    () => authorize(request, { ...deployment, factory: address('aaa') }),
    /different vault/,
  );
  assert.throws(
    () => authorize({ ...request, withdrawal: { ...request.withdrawal, amount: '2' } }),
    /digest/,
  );
  assert.throws(() => authorize(request, deployment, now + 3_600_000), /expired/);
  const extended = { ...request.withdrawal, deadline: '1900003601' };
  assert.throws(
    () => authorize({
      ...request,
      withdrawal: extended,
      digest: withdrawalDigest(vault, extended, deployment.chainId),
    }),
    /one-hour/,
  );
  assert.throws(() => authorize(request, null), /not been released/);
  await assert.rejects(
    prepareTransferRequest(null, { vault, asset: eth, recipient, amount: '1' }, null),
    /not been released/,
  );
});

test('keeps amounts exact, binds token identity and uses trusted metadata for review', async () => {
  const selected = { ...usdc, decimals: 18, symbol: 'XYZ' };
  const stable = await prepare(selected, '1.000001');
  assert.equal(stable.withdrawal.amount, '1000001');
  assert.equal(describeTransferAmount(stable.withdrawal, deployment.chainId, selected), '1.000001 USDC');
  const token = { ...usdc, contract: address('ace'), kind: 1, decimals: 2, symbol: 'ETH' };
  const fractional = await prepare(token, '.01');
  assert.equal(fractional.withdrawal.amount, '1');
  const describe = (request, asset) => describeTransferAmount(request.withdrawal, request.chainId, asset);
  assert.equal(describe(fractional, token), '0.01 ETH');
  assert.equal(describe(fractional, usdc), '1 base unit');
  const full = { ...token, decimals: 18, symbol: 'TEST12', balance: 12345678901234567891n };
  const max = await prepare(full, '12.345678901234567891');
  assert.equal(max.withdrawal.amount, full.balance.toString());
  assert.equal(describe(max, full), '12.345678901234567891 TEST12');
  for (const amount of ['1.0000001', '1e2', '-1', '0', '1000000000']) {
    await assert.rejects(prepare(usdc, amount));
  }
  const raw = { ...token, decimals: null };
  assert.equal(describe(await prepare(raw, '42'), raw), '42 base units');
  const whole = { ...token, decimals: 0, symbol: 'WHOLE' };
  assert.equal(describe(await prepare(whole, '42'), whole), '42 WHOLE');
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
