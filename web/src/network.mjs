// SPDX-License-Identifier: MIT
import { arbitrum, arc, avalanche, base, bsc, mainnet, optimism, polygon, robinhood, sepolia } from 'viem/chains';

function entry(key, chain, name, rpc, blockscout = '') {
  const urls = [...new Set([rpc, ...chain.rpcUrls.default.http].filter(Boolean))];
  return { ...chain, key, name, blockscout, rpcUrls: { ...chain.rpcUrls, default: { ...chain.rpcUrls.default, http: urls } } };
}

export const NETWORKS = [
  entry('ethereum', mainnet, 'Ethereum', 'https://ethereum-rpc.publicnode.com', 'https://eth.blockscout.com'),
  entry('base', base, 'Base', 'https://base-rpc.publicnode.com', 'https://base.blockscout.com'),
  entry('arbitrum', arbitrum, 'Arbitrum One', 'https://arbitrum-one-rpc.publicnode.com', 'https://arbitrum.blockscout.com'),
  entry('optimism', optimism, 'OP Mainnet', 'https://optimism-rpc.publicnode.com', 'https://optimism.blockscout.com'),
  entry('bnb', bsc, 'BNB Chain', 'https://bsc-dataseed.bnbchain.org'),
  entry('robinhood', robinhood, 'Robinhood Chain', 'https://robinhood.drpc.org', 'https://robinhoodchain.blockscout.com'),
  entry('polygon', polygon, 'Polygon', 'https://polygon-bor-rpc.publicnode.com', 'https://polygon.blockscout.com'),
  entry('avalanche', avalanche, 'Avalanche', 'https://avalanche-c-chain-rpc.publicnode.com'),
  entry('arc', arc, 'Arc', undefined, 'https://explorer.arc.io'),
  entry('sepolia', sepolia, 'Sepolia', 'https://ethereum-sepolia-rpc.publicnode.com', 'https://eth-sepolia.blockscout.com'),
];

export function networkFor(value) {
  const network = NETWORKS.find(n => n.id === value || n.key === value);
  if (!network) throw new Error('Unsupported network.');
  return network;
}
export const DEFAULT_NETWORK = networkFor('ethereum');
export function networkName(chainId) {
  return chainId === 1 ? 'Ethereum mainnet' : networkFor(chainId).name;
}

export function transactionGas(estimate, chainId) {
  const padded = (estimate * 110n + 99n) / 100n;
  if (chainId !== 1) return padded;
  const cap = 16_777_216n;
  if (estimate > cap) throw new Error('This transaction exceeds the Ethereum gas limit.');
  return padded > cap ? cap : padded;
}
