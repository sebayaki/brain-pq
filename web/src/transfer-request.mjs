// SPDX-License-Identifier: MIT
import { formatUnits, zeroAddress } from 'viem';
import { deploymentFor } from './deployments.mjs';
import { DEFAULT_NETWORK, networkName } from './network.mjs';
import { assetsForNetwork } from './balances.mjs';
import {
  checkedAddress,
  inspectVault,
  normalizeWithdrawal,
  predictVault,
  withdrawalDigest,
} from './chain.mjs';

const LIFETIME = 3600n;

function fungibleAsset(kind, token, chainId, selected) {
  if (kind > 1) return;
  const contract = kind === 0 ? null : token.toLowerCase();
  const known = assetsForNetwork(chainId).find((asset) => asset.contract === contract);
  if (known) return known;
  if (selected?.contract?.toLowerCase() === contract && (selected.kind ?? 1) === 1) return selected;
}

export function baseUnits(amount, decimals) {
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
  deployment = deploymentFor(client?.chain?.id ?? DEFAULT_NETWORK.id),
  now = Date.now(),
) {
  const v = await inspectVault(client, vault, deployment);
  const kind = asset.kind ?? (asset.contract === null ? 0 : 1);
  const token = kind === 0 ? zeroAddress : checkedAddress(asset.contract);
  const decimals = fungibleAsset(kind, token, deployment.chainId, asset)?.decimals ?? 0;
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
    chainId: deployment.chainId,
    vault: v.address,
    withdrawal,
    digest: withdrawalDigest(v.address, withdrawal, deployment.chainId),
  };
}

export function authorizeTransferRequest(
  request,
  keys,
  deployment = deploymentFor(request.chainId),
  now = Date.now(),
) {
  if (!deployment) throw new Error(`The ${DEFAULT_NETWORK.name} deployment has not been released.`);
  if (request.chainId !== deployment.chainId)
    throw new Error(`This transfer does not belong to ${networkName(deployment.chainId)}.`);
  if (!keys || predictVault(keys, deployment) !== request.vault)
    throw new Error('These signing keys belong to a different vault.');
  if (withdrawalDigest(request.vault, request.withdrawal, request.chainId) !== request.digest)
    throw new Error('The transfer details do not match the reviewed digest.');
  const remaining = BigInt(request.withdrawal.deadline) - BigInt(Math.floor(now / 1000));
  if (remaining <= 0n) throw new Error('This request has expired. Prepare a fresh transfer.');
  if (remaining > LIFETIME)
    throw new Error('The request exceeds the one-hour authorization window.');
  return request;
}

export function describeTransferAmount(withdrawal, chainId = DEFAULT_NETWORK.id, selectedAsset) {
  const { amount, kind, token } = normalizeWithdrawal(withdrawal);
  const asset = fungibleAsset(kind, token, chainId, selectedAsset);
  if (asset?.decimals != null) {
    return formatUnits(BigInt(amount), asset.decimals) + ' ' + (asset.symbol || 'ERC-20');
  }
  if (kind === 2) return '1 NFT';
  return [amount, kind === 1 ? 'base' : '', amount === '1' ? 'unit' : 'units']
    .filter(Boolean)
    .join(' ');
}
