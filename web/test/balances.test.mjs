// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import test from 'node:test';
import { readBalances, readMainnetBalances } from '../src/balances.mjs';

const owner = '0x111122223333444455556666777788889999aaaa';
const block = '0x12ac45';
const contracts = [
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  '0xdac17f958d2ee523a2206206994597c13d831ec7',
  '0x6b175474e89094c44da98b954eedeac495271d0f',
];
const zeroWord = '0x' + '0'.repeat(64);

function mockProvider(handlers = {}) {
  const methods = {
    eth_chainId: () => '0x1',
    eth_blockNumber: () => block,
    eth_getBalance: () => '0x0',
    eth_call: () => zeroWord,
    ...handlers,
  };
  return { request: async ({ method, params }) => methods[method](params) };
}

test('reads the four mainnet assets at the same block with exact base units', async () => {
  const tokenCalls = [];
  const nativeCalls = [];
  const maximumWord = '0x' + 'f'.repeat(64);
  const tokenReplies = [zeroWord, '0x' + '0'.repeat(63) + '1', maximumWord];
  const provider = mockProvider({
    eth_getBalance(params) {
      nativeCalls.push(params);
      return '0x20000000000001';
    },
    eth_call(params) {
      tokenCalls.push(params);
      return tokenReplies[contracts.indexOf(params[0].to)];
    },
  });
  const { blockNumber, balances } = await readBalances(provider, owner);

  assert.equal(blockNumber, BigInt(block));
  assert.deepEqual(nativeCalls, [[owner, block]]);
  const data = '0x70a08231000000000000000000000000111122223333444455556666777788889999aaaa';
  assert.deepEqual(tokenCalls, contracts.map((to) => [{ to, data }, block]));
  assert.deepEqual(balances.map((asset) => [asset.symbol, asset.decimals, asset.balance]), [
    ['ETH', 18, 9007199254740993n],
    ['USDC', 6, 0n],
    ['USDT', 6, 1n],
    ['DAI', 18, (1n << 256n) - 1n],
  ]);
  assert.ok(balances.every((asset) => asset.error === null));
});

test('distinguishes failed or malformed reads from zero balances', async () => {
  const provider = mockProvider({
    eth_getBalance: () => '',
    eth_call([{ to }]) {
      if (to === contracts[0]) throw new Error('RPC rate limit.');
      if (to === contracts[1]) return '0x';
      return zeroWord;
    },
  });
  const { balances } = await readMainnetBalances(provider, owner);
  assert.deepEqual(balances.map(({ balance, error }) => [balance, error]), [
    [null, 'Invalid balance response.'],
    [null, 'RPC rate limit.'],
    [null, 'Invalid balance response.'],
    [0n, null],
  ]);
});

test('rejects an invalid address before making any RPC request', async () => {
  await assert.rejects(readMainnetBalances({ request: assert.fail }, '0x1234'), /20-byte/);
});

test('rejects an unavailable block and a provider on the wrong chain', async () => {
  await assert.rejects(readMainnetBalances(mockProvider({ eth_blockNumber: () => null }), owner), /block/);
  await assert.rejects(readMainnetBalances(mockProvider({ eth_chainId: () => '0x89' }), owner), /mainnet/);
});

test('discards results if the wallet switches chains during the read', async () => {
  let chain = '0x1';
  const provider = mockProvider({
    eth_chainId: () => chain,
    eth_getBalance() {
      chain = '0x89';
      return '0x0';
    },
  });
  await assert.rejects(readMainnetBalances(provider, owner), /mainnet/);
});

test('the Sepolia client queries its native balance and the Circle test token', async () => {
  const contracts = [];
  const provider = mockProvider({
    eth_chainId: () => '0xaa36a7',
    eth_call([{to}]) { contracts.push(to); return zeroWord; },
  });
  const {balances} = await readBalances(provider, owner, 11155111);
  assert.deepEqual(balances.map((asset) => asset.symbol), ['ETH', 'USDC']);
  assert.deepEqual(contracts, ['0x1c7d4b196cb0c7b01d743fbc6116a902379c7238']);
  await assert.rejects(readBalances(mockProvider(), owner, 11155111), /Sepolia/);
});
