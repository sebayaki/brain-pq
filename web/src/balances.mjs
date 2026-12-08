// SPDX-License-Identifier: MIT
import { DEFAULT_NETWORK, networkFor, networkName } from './network.mjs';

const ether = { symbol: 'ETH', decimals: 18, contract: null };

export const MAINNET_ASSETS = [
  ether,
  { symbol: 'USDC', decimals: 6, contract: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
  { symbol: 'USDT', decimals: 6, contract: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
  { symbol: 'DAI', decimals: 18, contract: '0x6b175474e89094c44da98b954eedeac495271d0f' },
];

// Circle publishes a distinct testnet USDC contract for Ethereum Sepolia.
const SEPOLIA_ASSETS = [
  ether,
  { symbol: 'USDC', decimals: 6, contract: '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238' },
];
export function assetsForNetwork(chainId = DEFAULT_NETWORK.id) {
  if (chainId === 11155111) return SEPOLIA_ASSETS;
  if (chainId === 1) return MAINNET_ASSETS;
  const { symbol, decimals } = networkFor(chainId).nativeCurrency;
  // Circle's native USDC contracts. Arc already exposes USDC as its gas currency.
  const usdc = {
    8453: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    42161: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
    10: '0x0b2c639c533813f4aa9d7837caf62653d097ff85',
    137: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359',
    43114: '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e',
  }[chainId];
  return [{ symbol, decimals, contract: null }, ...(usdc ? [{ symbol: 'USDC', decimals: 6, contract: usdc }] : [])];
}

const quantity = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i;
const uint256Word = /^0x[0-9a-f]{64}$/i;

async function requireNetwork(provider, chainId) {
  if (await provider.request({ method: 'eth_chainId' }) !== '0x' + chainId.toString(16)) {
    throw new Error(`Connect to ${networkName(chainId)} to read these balances.`);
  }
}

/**
 * Read one address at a single block height through an EIP-1193 provider.
 * Returns { blockNumber: bigint, balances: Array<{ symbol, decimals, contract,
 * balance: bigint | null, error: string | null }> }. Balances are in base units.
 * A failed asset has a null balance. Address, chain, and block errors reject the read.
 */
export async function readBalances(provider, address, chainId = DEFAULT_NETWORK.id) {
  if (typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new TypeError('Expected a 20-byte Ethereum address.');
  }
  await requireNetwork(provider, chainId);
  const block = await provider.request({ method: 'eth_blockNumber' });
  if (typeof block !== 'string' || !quantity.test(block)) {
    throw new Error('Invalid Ethereum block number.');
  }

  // balanceOf(address) takes one left-padded ABI word.
  const data = '0x70a08231' + address.slice(2).toLowerCase().padStart(64, '0');
  const balances = await Promise.all(assetsForNetwork(chainId).map(async (asset) => {
    try {
      const result = asset.contract === null
        ? await provider.request({ method: 'eth_getBalance', params: [address, block] })
        : await provider.request({ method: 'eth_call', params: [{ to: asset.contract, data }, block] });
      const encoding = asset.contract === null ? quantity : uint256Word;
      if (typeof result !== 'string' || !encoding.test(result)) {
        throw new Error('Invalid balance response.');
      }
      return { ...asset, balance: BigInt(result), error: null };
    } catch (error) {
      return { ...asset, balance: null, error: error?.message || 'Balance unavailable.' };
    }
  }));

  // A wallet provider can switch chains while the four requests are in flight.
  await requireNetwork(provider, chainId);
  return { blockNumber: BigInt(block), balances };
}

export const readMainnetBalances = (provider, address) => readBalances(provider, address, 1);
