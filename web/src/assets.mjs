// SPDX-License-Identifier: BUSL-1.1
import { decodeEventLog, padHex, parseAbi, parseAbiItem, toEventSelector } from 'viem';
import { NETWORK } from './network.mjs';
import { checkedAddress } from './chain.mjs';

const tokenAbi = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function balanceOf(address account,uint256 id) view returns (uint256)',
  'function ownerOf(uint256 id) view returns (address)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
]);
const single = parseAbiItem(
  'event TransferSingle(address indexed operator,address indexed from,address indexed to,uint256 id,uint256 value)',
);
const batch = parseAbiItem(
  'event TransferBatch(address indexed operator,address indexed from,address indexed to,uint256[] ids,uint256[] values)',
);
const transferTopic = toEventSelector('Transfer(address,address,uint256)');
const singleTopic = toEventSelector(single);
const batchTopic = toEventSelector(batch);

export function manualAsset(kind, contract, tokenId = '0') {
  if (![1, 2, 3, '1', '2', '3'].includes(kind)) throw new Error('Choose a token standard.');
  if (
    !['string', 'number', 'bigint'].includes(typeof tokenId) ||
    (typeof tokenId === 'number' && !Number.isSafeInteger(tokenId)) ||
    !/^(0|[1-9]\d{0,77})$/.test(String(tokenId)) ||
    BigInt(tokenId) >= 2n ** 256n
  ) {
    throw new Error('Enter a valid token ID.');
  }
  if (Number(kind) === 1 && String(tokenId) !== '0') throw new Error('ERC-20 uses token ID zero.');
  return { kind: Number(kind), contract: checkedAddress(contract), tokenId: String(tokenId) };
}

export async function readAsset(client, vault, asset) {
  const a = manualAsset(asset.kind, asset.contract, asset.tokenId);
  const address = checkedAddress(vault);
  if ((await client.getChainId()) !== NETWORK.id) throw new Error(`Connect to ${NETWORK.name}.`);
  const call = (fn, args) =>
    client.readContract({ address: a.contract, abi: tokenAbi, functionName: fn, args });
  const [balance, decimals, symbol] = await Promise.all([
    a.kind === 2
      ? call('ownerOf', [BigInt(a.tokenId)]).then((owner) =>
          checkedAddress(owner) === address ? 1n : 0n,
        )
      : call('balanceOf', a.kind === 1 ? [address] : [address, BigInt(a.tokenId)]),
    a.kind === 1 ? call('decimals', []).catch(() => null) : 0,
    a.kind === 3 ? '' : call('symbol', []).catch(() => ''),
  ]);
  // Metadata comes from arbitrary token contracts. The UI displays it as plain text.
  const cleanSymbol =
    typeof symbol === 'string' && /^[\p{L}\p{N} ._$-]{1,24}$/u.test(symbol) ? symbol : '';
  return {
    ...a,
    balance,
    decimals,
    symbol: cleanSymbol || ['', 'ERC-20', 'ERC-721', 'ERC-1155'][a.kind],
  };
}

function receivedItems(log, paddedRecipient) {
  const topics = log.topics;
  if (!topics || log.removed) return [];
  if (topics[0] === transferTopic && topics[2]?.toLowerCase() === paddedRecipient) {
    if (topics.length === 3 && /^0x[0-9a-f]{64}$/i.test(log.data))
      return [manualAsset(1, log.address)];
    if (topics.length === 4 && log.data === '0x' && /^0x[0-9a-f]{64}$/i.test(topics[3])) {
      return [manualAsset(2, log.address, BigInt(topics[3]))];
    }
  }
  if (
    topics.length === 4 &&
    topics[3]?.toLowerCase() === paddedRecipient &&
    (topics[0] === singleTopic || topics[0] === batchTopic)
  ) {
    const event = decodeEventLog({ abi: [single, batch], topics, data: log.data, strict: true });
    const ids = event.eventName === 'TransferSingle' ? [event.args.id] : event.args.ids;
    return ids.map((id) => manualAsset(3, log.address, id));
  }
  return [];
}

/** Read one bounded slice of finalized receipts. Persist assets together with nextBlock. */
export async function scanReceived(client, vault, startBlock) {
  const padded = padHex(checkedAddress(vault).toLowerCase(), { size: 32 });
  if (!/^(0|[1-9]\d*)$/.test(String(startBlock))) throw new Error('Invalid discovery start block.');
  if ((await client.getChainId()) !== NETWORK.id) throw new Error(`Connect to ${NETWORK.name}.`);
  const start = BigInt(startBlock);
  const tip = (await client.getBlock({ blockTag: 'finalized' })).number;
  if (start > tip) return { assets: [], nextBlock: start, complete: true };
  let end = start + 1999n < tip ? start + 1999n : tip;
  let results;
  while (true) {
    const range = { fromBlock: '0x' + start.toString(16), toBlock: '0x' + end.toString(16) };
    try {
      results = await Promise.all(
        [
          [transferTopic, null, padded],
          [[singleTopic, batchTopic], null, null, padded],
        ].map((topics) =>
          client.request({ method: 'eth_getLogs', params: [{ ...range, topics }] }),
        ),
      );
      break;
    } catch (error) {
      if (
        end === start ||
        !/range|too many (?:results|logs)|response size|more than .*results|block limit|limit exceeded/i.test(
          error?.message ?? '',
        )
      )
        throw error;
      end = start + (end - start) / 2n;
    }
  }
  const found = new Map();
  for (const logs of results) {
    for (const log of logs) {
      // Any contract can emit a standard-looking topic with nonstandard data.
      try {
        for (const a of receivedItems(log, padded))
          found.set([a.kind, a.contract, a.tokenId].join(':'), a);
      } catch {
        /* Ignore malformed token events. */
      }
    }
  }
  return { assets: [...found.values()], nextBlock: end + 1n, complete: end === tip };
}
