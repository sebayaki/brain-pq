// SPDX-License-Identifier: MIT
import { sepolia } from 'viem/chains';

// Each build targets one network regardless of the connected wallet.
export const NETWORK = sepolia;
export const CHAIN_HEX = '0x' + NETWORK.id.toString(16);
// The build's content security policy lets the page contact only these origins and viem's
// default mainnet RPC, which confirms a tip.
export const RPC_URLS = [
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://sepolia.gateway.tenderly.co',
];
export const BLOCKSCOUT_URL = 'https://eth-sepolia.blockscout.com';

export function networkName(chainId) {
  if (chainId === NETWORK.id) return NETWORK.name;
  if (chainId === 1) return 'Ethereum mainnet';
  throw new Error('Unsupported network.');
}
