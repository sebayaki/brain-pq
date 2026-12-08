// SPDX-License-Identifier: MIT
import { decodeEventLog, padHex, parseAbi, parseAbiItem, toEventSelector } from 'viem';
import { DEFAULT_NETWORK } from './network.mjs';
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

function isNativeEmitter(address, chainId) {
  const lower = address?.toLowerCase();
  // EIP-7708 emits native transfers. Arc's ERC-20 USDC interface also shares the native balance.
  return lower === '0xfffffffffffffffffffffffffffffffffffffffe' ||
    (chainId === 5042 && lower === '0x3600000000000000000000000000000000000000');
}

export function manualAsset(kind, contract, tokenId = '0', chainId = DEFAULT_NETWORK.id) {
  if (typeof contract === 'string' && isNativeEmitter(contract, chainId))
    throw new Error('The native currency is already included in your balance.');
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
  const network = client.chain ?? DEFAULT_NETWORK;
  const a = manualAsset(asset.kind, asset.contract, asset.tokenId, network.id);
  const address = checkedAddress(vault);
  if ((await client.getChainId()) !== network.id) throw new Error(`Connect to ${network.name}.`);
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

function receivedItems(log, paddedRecipient, chainId) {
  const topics = log.topics;
  if (!topics || log.removed || isNativeEmitter(log.address, chainId)) return [];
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
export async function scanReceived(client, vault, startBlock, endBlock = null) {
  const padded = padHex(checkedAddress(vault).toLowerCase(), { size: 32 });
  if (!/^(0|[1-9]\d*)$/.test(String(startBlock))) throw new Error('Invalid discovery start block.');
  const network = client.chain ?? DEFAULT_NETWORK;
  if ((await client.getChainId()) !== network.id) throw new Error(`Connect to ${network.name}.`);
  const start = BigInt(startBlock);
  const tip = endBlock ?? (await client.getBlock({ blockTag: 'finalized' })).number;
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
        for (const a of receivedItems(log, padded, network.id))
          found.set([a.kind, a.contract, a.tokenId].join(':'), a);
      } catch {
        /* Ignore malformed token events. */
      }
    }
  }
  return { assets: [...found.values()], nextBlock: end + 1n, complete: end === tip };
}

// Blockscout supplies token identities. Balances and ownership come from the selected chain.
export async function* indexedHoldings(address, signal, network = DEFAULT_NETWORK) {
  const owner = checkedAddress(address);
  if (!network.blockscout) throw new Error('This network uses RPC token discovery.');
  for (const [endpoint, type] of [
    ['tokens', 'ERC-20'],
    ['nft', 'ERC-721,ERC-1155'],
  ]) {
    const url = new URL(`${network.blockscout}/api/v2/addresses/${owner}/${endpoint}`);
    let cursor = null;
    const seen = new Set();
    do {
      url.search = new URLSearchParams({ ...cursor, type }).toString();
      if (seen.has(url.search)) throw new Error('The token index could not finish this page.');
      seen.add(url.search);
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) throw new Error('The token index is unavailable.');
      const page = await response.json();
      if (!Array.isArray(page.items) || !Object.hasOwn(page, 'next_page_params')) {
        throw new Error('The token index returned an incomplete page.');
      }
      const found = [];
      for (const item of page.items) {
        const token = item?.token;
        const kind = { 'ERC-20': 1, 'ERC-721': 2, 'ERC-1155': 3 }[token?.type];
        if (!kind || (kind === 1) !== (endpoint === 'tokens')) continue;
        const id = kind === 1 ? '0' : item.id;
        if (id == null) throw new Error('The collection index is incomplete.');
        const contract = token.address_hash ?? token.address;
        if (!isNativeEmitter(contract, network.id)) found.push(manualAsset(kind, contract, id));
      }
      yield found;
      cursor = page.next_page_params;
    } while (cursor && !signal.aborted);
  }
}

// Cover recent incoming transfers first, then fill older history in bounded ranges.
// Both cursors are exclusive. Advance them only after a successful log query.
export function nextHistoryRange(record, floor, tip) {
  if (floor > tip) return null;
  const head = record.head == null ? null : BigInt(record.head);
  if (head === null)
    return { from: tip - floor < 1999n ? floor : tip - 1999n, to: tip, first: true };
  if (head <= tip) return { from: head < floor ? floor : head, to: tip };
  const before = BigInt(record.before);
  return before > floor
    ? { from: before - floor < 2000n ? floor : before - 2000n, to: before - 1n, older: true }
    : null;
}
