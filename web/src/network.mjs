// SPDX-License-Identifier: BUSL-1.1
import { sepolia } from 'viem/chains';

// A build targets one network. Imported files and wallet state cannot change this selection.
export const NETWORK = sepolia;
export const CHAIN_HEX = '0x' + NETWORK.id.toString(16);
export const RPC_URLS = [
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://sepolia.gateway.tenderly.co',
];

export function networkName(chainId) {
  if (chainId === NETWORK.id) return NETWORK.name;
  if (chainId === 1) return 'Ethereum mainnet';
  throw new Error('Unsupported network.');
}
