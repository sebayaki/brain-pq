// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters, padHex, toEventSelector, toHex, zeroAddress } from 'viem';
import { DEFAULT_NETWORK as NETWORK } from '../src/network.mjs';
import {
  indexedHoldings,
  manualAsset,
  nextHistoryRange,
  readAsset,
  scanReceived,
} from '../src/assets.mjs';

const vault = '0x0000000000000000000000000000000000000011';
const token = '0x0000000000000000000000000000000000000055';
const nativeEmitter = '0xfffffffffffffffffffffffffffffffffffffffe';
const receiver = padHex(vault, { size: 32 });
const sender = padHex(zeroAddress, { size: 32 });
const transfer = toEventSelector('Transfer(address,address,uint256)');
const batch = toEventSelector('TransferBatch(address,address,address,uint256[],uint256[])');

test('normalizes manual assets and rechecks ownership and metadata from the token contract', async () => {
  assert.throws(() => manualAsset(1, token, '42'), /zero/);
  assert.throws(() => manualAsset(1, nativeEmitter), /native currency is already included/);
  const arcUsdc = '0x3600000000000000000000000000000000000000';
  assert.throws(() => manualAsset(1, arcUsdc, '0', 5042), /native currency is already included/);
  assert.equal(manualAsset(1, arcUsdc, '0', 1).contract, arcUsdc);
  assert.throws(() => manualAsset(3, token, -1), /ID/);
  assert.throws(() => manualAsset(3, token, 2n ** 256n), /ID/);
  const c = {
    getChainId: async () => NETWORK.id,
    readContract: async ({ functionName }) =>
      ({ ownerOf: vault, symbol: '<script>' })[functionName],
  };
  assert.deepEqual(await readAsset(c, vault, manualAsset(2, token, 7)), {
    kind: 2,
    contract: token,
    tokenId: '7',
    balance: 1n,
    decimals: 0,
    symbol: 'ERC-721',
  });
  await assert.rejects(
    readAsset(
      { ...c, readContract: () => Promise.reject(Error('unavailable')) },
      vault,
      manualAsset(1, token),
    ),
    /unavailable/,
  );
});

test('reads ERC20, ERC721 and ERC1155 logs by recipient and paginates finalized blocks', async () => {
  const params = [];
  const logs = [
    { address: nativeEmitter, topics: [transfer, sender, receiver], data: toHex(1n, { size: 32 }) },
    { address: token, topics: [transfer, sender, receiver], data: toHex(5n, { size: 32 }) },
    { address: token, topics: [transfer, sender, receiver, toHex(7n, { size: 32 })], data: '0x' },
    { address: token, topics: [transfer, sender, sender, toHex(4n, { size: 32 })], data: '0x' },
  ];
  const c = {
    getChainId: async () => NETWORK.id,
    getBlock: async ({ blockTag }) => {
      assert.equal(blockTag, 'finalized');
      return { number: 2500n };
    },
    request: async ({ params: [p] }) => {
      params.push(p);
      return p.topics.length === 3
        ? logs
        : [
            {
              address: token,
              topics: [batch, sender, sender, receiver],
              data: encodeAbiParameters(
                [{ type: 'uint256[]' }, { type: 'uint256[]' }],
                [
                  [12n, 12n, 15n],
                  [1n, 1n, 2n],
                ],
              ),
            },
          ];
    },
  };
  const result = await scanReceived(c, vault, 100n);
  assert.equal(result.complete, false);
  assert.equal(result.nextBlock, 2100n);
  assert.deepEqual(
    result.assets.map((a) => [a.kind, a.tokenId]),
    [
      [1, '0'],
      [2, '7'],
      [3, '12'],
      [3, '15'],
    ],
  );
  assert.deepEqual(
    params.map((p) => p.topics.at(-1)),
    [receiver, receiver],
  );
  assert.ok(params.every((p) => p.fromBlock === '0x64' && p.toBlock === '0x833' && !p.address));
  const last = await scanReceived(c, vault, 2100n);
  assert.equal(last.complete, true);
  assert.equal(last.nextBlock, 2501n);
});

test('RPC failures keep the caller cursor retryable and bounded range errors shrink the request', async () => {
  const c = {
    getChainId: async () => NETWORK.id,
    getBlock: async () => ({ number: 5000n }),
    request: async ({ params: [p] }) => {
      if (BigInt(p.toBlock) - BigInt(p.fromBlock) > 100n) throw Error('block range too wide');
      return [];
    },
  };
  const result = await scanReceived(c, vault, 100n);
  assert.ok(result.nextBlock > 100n && result.nextBlock <= 201n);
  await assert.rejects(
    scanReceived(
      {
        ...c,
        request: async () => {
          throw Error('offline');
        },
      },
      vault,
      100n,
    ),
    /offline/,
  );
});

test('discovers every index page by address and keeps balances out of untrusted index data', async (t) => {
  const requests = [];
  const nft = '0x0000000000000000000000000000000000000066';
  const pages = [
    {
      items: [
        { token: { type: 'ERC-20', address_hash: nativeEmitter }, value: '1' },
        { token: { type: 'ERC-20', address_hash: token }, value: '9000' },
      ],
      next_page_params: { items_count: 1 },
    },
    { items: [], next_page_params: null },
    {
      items: [{ token: { type: 'ERC-1155', address_hash: nft }, id: '7', value: '33' }],
      next_page_params: null,
    },
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(new URL(url));
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    return new Response(JSON.stringify(pages.shift()));
  });
  const found = [];
  for await (const page of indexedHoldings(vault, new AbortController().signal))
    found.push(...page);
  assert.deepEqual(found, [manualAsset(1, token), manualAsset(3, nft, '7')]);
  assert.deepEqual(
    requests.map((url) => url.searchParams.get('items_count')),
    [null, '1', null],
  );
  assert.ok(requests.every((url) => url.pathname.includes(vault)));
});

test('discovers recent holdings first, resumes previous history and tracks newly finalized head', () => {
  const record = { before: null, head: null };
  assert.deepEqual(nextHistoryRange(record, 89n, 75n), null);
  assert.deepEqual(nextHistoryRange(record, 0n, 6000n), { from: 4001n, to: 6000n, first: true });
  Object.assign(record, { before: '4001', head: '6001' });
  assert.deepEqual(nextHistoryRange(record, 0n, 6000n), { from: 2001n, to: 4000n, older: true });
  assert.deepEqual(nextHistoryRange(record, 3700n, 6000n), { from: 3700n, to: 4000n, older: true });
  assert.deepEqual(nextHistoryRange(record, 3700n, 6010n), { from: 6001n, to: 6010n });
  assert.equal(nextHistoryRange({ before: '3700', head: '6011' }, 3700n, 6010n), null);
});

test('gives a specific recovery action for wallet, token, transport and balance failures', async () => {
  const { errorText } = await import('../src/workspace.mjs');
  assert.match(
    errorText({ shortMessage: 'Request failed', cause: { code: 4001 } }),
    /closed the wallet/,
  );
  assert.match(errorText(new Error('execution reverted'), 'asset'), /token standard/);
  assert.match(errorText(new Error('execution reverted'), 'transfer'), /asset and recipient/);
  assert.match(errorText(new Error('insufficient funds for gas')), /wallet paying gas/);
  assert.match(errorText(new Error('The amount exceeds the available balance')), /smaller amount/);
  assert.match(errorText({ shortMessage: 'HTTP request failed.' }), /connection|offline/);
});
