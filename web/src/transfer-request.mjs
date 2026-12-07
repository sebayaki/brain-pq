// SPDX-License-Identifier: BUSL-1.1
import { formatUnits, zeroAddress } from 'viem';
import { NETWORK, networkName } from './network.mjs';
import { assetsForNetwork } from './balances.mjs';
import {
  OFFICIAL_DEPLOYMENT,
  checkedAddress,
  inspectVault,
  normalizeWithdrawal,
  predictVault,
  withdrawalDigest,
} from './chain.mjs';

const FORMAT = 'brainpq-transfer-request-v1';
const LIFETIME = 3600n;
const requestFields = [
  'format',
  'chainId',
  'vault',
  'slhKeyHash',
  'mlKeyHash',
  'withdrawal',
  'digest',
];
const transferFields = ['kind', 'token', 'recipient', 'amount', 'tokenId', 'nonce', 'deadline'];

function knownAsset(kind, token, chainId) {
  return assetsForNetwork(chainId).find((asset) =>
    kind === 0 ? asset.contract === null : kind === 1 && asset.contract === token.toLowerCase(),
  );
}

function baseUnits(amount, decimals) {
  if (typeof amount !== 'string' || amount.length > 340 || !/^(?:\d+|\d*\.\d+)$/.test(amount)) {
    throw new Error('Enter a positive decimal amount.');
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new Error('Invalid asset decimals.');
  }
  const [whole, fraction = ''] = amount.split('.');
  if (fraction.length > decimals) {
    throw new Error(
      decimals ? 'The amount has too many decimal places.' : 'Enter a whole number of units.',
    );
  }
  return BigInt(whole + fraction.padEnd(decimals, '0'));
}

export async function prepareTransferRequest(
  client,
  { vault, asset, recipient, amount },
  deployment = OFFICIAL_DEPLOYMENT,
  now = Date.now(),
) {
  const v = await inspectVault(client, vault, deployment);
  const kind = asset.kind ?? (asset.contract === null ? 0 : 1);
  const token = kind === 0 ? zeroAddress : checkedAddress(asset.contract);
  const decimals =
    kind < 2 ? (knownAsset(kind, token, deployment.chainId)?.decimals ?? asset.decimals ?? 0) : 0;
  const quantity = kind === 2 ? 1n : baseUnits(amount, decimals);
  if (typeof asset.balance !== 'bigint' || quantity > asset.balance) {
    throw new Error('The amount exceeds the available balance or the balance is unavailable.');
  }
  const withdrawal = normalizeWithdrawal({
    kind,
    token,
    recipient,
    amount: quantity,
    tokenId: asset.tokenId ?? '0',
    nonce: v.nonce,
    deadline: BigInt(Math.floor(now / 1000)) + LIFETIME,
  });
  return {
    format: FORMAT,
    chainId: deployment.chainId,
    vault: v.address,
    slhKeyHash: v.slhKeyHash,
    mlKeyHash: v.mlKeyHash,
    withdrawal,
    digest: withdrawalDigest(v.address, withdrawal, deployment.chainId),
  };
}

function hasFields(value, fields) {
  return (
    value &&
    typeof value === 'object' &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key))
  );
}

export function parseTransferRequest(input, deployment = OFFICIAL_DEPLOYMENT, now = Date.now()) {
  if (!deployment) throw new Error(`The ${NETWORK.name} deployment has not been released.`);
  if (typeof input === 'string' && input.length > 4096)
    throw new Error('The transfer request is too large.');
  const p = typeof input === 'string' ? JSON.parse(input) : input;
  if (
    !hasFields(p, requestFields) ||
    p.format !== FORMAT ||
    p.chainId !== deployment.chainId ||
    !hasFields(p.withdrawal, transferFields) ||
    typeof p.withdrawal.kind !== 'number' ||
    !transferFields.slice(1).every((key) => typeof p.withdrawal[key] === 'string')
  ) {
    throw new Error(`Select a BrainPQ transfer request for ${networkName(deployment.chainId)}.`);
  }
  const vault = checkedAddress(p.vault);
  if (predictVault(p, deployment) !== vault) {
    throw new Error('The request does not match its official vault address.');
  }
  const withdrawal = normalizeWithdrawal(p.withdrawal);
  if (withdrawalDigest(vault, withdrawal, deployment.chainId) !== p.digest)
    throw new Error('The request digest does not match.');
  const remaining = BigInt(withdrawal.deadline) - BigInt(Math.floor(now / 1000));
  if (remaining <= 0n) throw new Error('This request has expired. Prepare a fresh transfer.');
  if (remaining > LIFETIME)
    throw new Error('The request exceeds the one-hour authorization window.');
  return {
    ...p,
    vault,
    withdrawal,
    slhKeyHash: p.slhKeyHash.toLowerCase(),
    mlKeyHash: p.mlKeyHash.toLowerCase(),
  };
}

export function authorizeTransferRequest(
  input,
  keys,
  deployment = OFFICIAL_DEPLOYMENT,
  now = Date.now(),
) {
  const request = parseTransferRequest(input, deployment, now);
  if (
    keys?.slhKeyHash?.toLowerCase() !== request.slhKeyHash ||
    keys?.mlKeyHash?.toLowerCase() !== request.mlKeyHash
  ) {
    throw new Error('These signing keys belong to a different vault.');
  }
  return request;
}

export function describeTransferAmount(withdrawal, chainId = NETWORK.id) {
  const { amount, kind, token } = normalizeWithdrawal(withdrawal);
  const asset = knownAsset(kind, token, chainId);
  if (asset) return formatUnits(BigInt(amount), asset.decimals) + ' ' + asset.symbol;
  if (kind === 2) return '1 NFT';
  return [amount, kind === 1 ? 'base' : '', amount === '1' ? 'unit' : 'units']
    .filter(Boolean)
    .join(' ');
}
