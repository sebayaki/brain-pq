// SPDX-License-Identifier: MIT
import {
  AbiDecodingDataSizeTooSmallError,
  BaseError,
  ContractFunctionZeroDataError,
  ExecutionRevertedError,
  concat,
  createPublicClient,
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  fallback,
  getAddress,
  getCreate2Address,
  hashTypedData,
  hexToBytes,
  http,
  isAddress,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
  zeroHash,
} from 'viem';
import { mlKeyCommitment, prepareMLKey } from './prepared-ml-key.mjs';
import { deploymentFor } from './deployments.mjs';
import { DEFAULT_NETWORK, networkName, transactionGas } from './network.mjs';
import { connectWallet } from './wallets.mjs';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

const fields = [
  { name: 'kind', type: 'uint8' },
  { name: 'token', type: 'address' },
  { name: 'recipient', type: 'address' },
  ...['amount', 'tokenId', 'nonce', 'deadline'].map((name) => ({ name, type: 'uint256' })),
];
const factoryAbi = parseAbi([
  'function slhVerifier() view returns (address)',
  'function mlVerifier() view returns (address)',
  'function predictVault(bytes32,bytes32) view returns (address)',
  'function createVault(bytes32,bytes32,bytes) returns (address)',
  'event VaultCreated(address indexed vault,bytes32 indexed slhKeyHash,bytes32 indexed mlKeyHash)',
]);
const vaultAbi = parseAbi([
  'struct Withdrawal { uint8 kind; address token; address recipient; uint256 amount; uint256 tokenId; uint256 nonce; uint256 deadline; }',
  'function withdrawalDigest(Withdrawal w) view returns (bytes32)',
  'function withdraw(Withdrawal w,bytes slhKey,bytes slhSignature,bytes preparedMLKey,bytes mlSignature)',
  'function nonce() view returns (uint256)',
  'function slhKeyHash() view returns (bytes32)',
  'function mlKeyHash() view returns (bytes32)',
  'function slhVerifier() view returns (address)',
  'function mlVerifier() view returns (address)',
  'event Withdrawn(uint256 indexed nonce,uint8 kind,address indexed token,address indexed recipient,uint256 amount,uint256 tokenId)',
]);
const UINT_MAX = 2n ** 256n - 1n;

const readers = new Map();
export function publicClient(network = DEFAULT_NETWORK) {
  if (!readers.has(network.id)) {
    readers.set(network.id, createPublicClient({
      chain: network, cacheTime: 0, ccipRead: false,
      transport: fallback(network.rpcUrls.default.http.map(url => http(url, { timeout: 5500, retryCount: 0 })), { retryCount: 0 }),
    }));
  }
  return readers.get(network.id);
}

export function checkedAddress(value, allowZero = false) {
  if (
    typeof value !== 'string' ||
    !isAddress(value) ||
    (!allowZero && value.toLowerCase() === zeroAddress)
  ) {
    throw new Error('Enter a valid Ethereum address.');
  }
  return getAddress(value);
}

function uint(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    throw new Error('Enter an exact whole number.');
  if (
    !['string', 'bigint', 'number'].includes(typeof value) ||
    !/^(0|[1-9]\d{0,77})$/.test(String(value)) ||
    BigInt(value) > UINT_MAX
  ) {
    throw new Error('Enter a non-negative integer in base units.');
  }
  return String(value);
}

function hex(value, bytes, label) {
  if (
    typeof value !== 'string' ||
    value.length !== 2 + 2 * bytes ||
    !/^0x[0-9a-f]+$/i.test(value)
  ) {
    throw new Error('Invalid ' + label + '.');
  }
  return value.toLowerCase();
}

function commitments(keys) {
  const pair = [hex(keys.slhKeyHash, 32, 'SLH key hash'), hex(keys.mlKeyHash, 32, 'ML key hash')];
  if (pair.includes(zeroHash)) throw new Error('Empty key commitment.');
  return pair;
}

function official(deployment) {
  if (!deployment) throw new Error(`The ${DEFAULT_NETWORK.name} deployment has not been released.`);
  networkName(deployment.chainId);
  return deployment;
}

export function predictVault(keys, deployment = deploymentFor(DEFAULT_NETWORK.id)) {
  const d = official(deployment);
  const args = encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'bytes32' }, { type: 'bytes32' }],
    [d.slhVerifier, d.mlVerifier, ...commitments(keys)],
  );
  return getCreate2Address({
    from: d.factory,
    salt: zeroHash,
    bytecode: concat([d.vaultCreationCode, args]),
  });
}

export class DeploymentUnavailableError extends Error {}

async function verifyFactory(client, deployment) {
  const d = official(deployment);
  if ((await client.getChainId()) !== d.chainId)
    throw new Error(`Connect to ${networkName(d.chainId)} to open this vault.`);
  const locations = [
    [d.factory, d.factoryCodeHash],
    [d.slhVerifier, d.slhCodeHash],
    [d.mlVerifier, d.mlCodeHash],
    [d.keccakHelper, d.helperCodeHash],
  ];
  const checks = await Promise.allSettled(
    locations.map(async ([address, expected]) => {
      const code = await client.getCode({ address });
      if (!code || code === '0x') {
        if (address === d.factory) throw new DeploymentUnavailableError('The official factory is not deployed on ' + networkName(d.chainId) + '.');
        throw new Error('Verifier bytecode differs from the release.');
      }
      if (keccak256(code) !== expected)
        throw new Error('Deployment bytecode differs from the release.');
    }),
  );
  for (const check of checks) if (check.status === 'rejected') throw check.reason;
  const [slh, ml] = await Promise.all(
    ['slhVerifier', 'mlVerifier'].map((functionName) =>
      client.readContract({ address: d.factory, abi: factoryAbi, functionName }),
    ),
  );
  if (
    getAddress(slh) !== getAddress(d.slhVerifier) ||
    getAddress(ml) !== getAddress(d.mlVerifier) ||
    getAddress(slh) === getAddress(ml)
  ) {
    throw new Error('Factory configuration differs from the release.');
  }
  return d;
}

async function checkedPrediction(client, keys, d) {
  const address = predictVault(keys, d);
  const onchain = await client.readContract({
    address: d.factory,
    abi: factoryAbi,
    functionName: 'predictVault',
    args: commitments(keys),
  });
  if (getAddress(onchain) !== address) throw new Error('Local and onchain vault addresses differ.');
  return address;
}

export class NotBrainPQVaultError extends Error {
  constructor(undeployed = false) {
    super(
      undeployed
        ? 'There is no deployed vault at this address.'
        : 'This address does not belong to the official factory.',
    );
    this.undeployed = undeployed;
  }
}

async function readVaultField(client, address, functionName) {
  try {
    return await client.readContract({ address, abi: vaultAbi, functionName });
  } catch (error) {
    // A generic RPC internal error can also be wrapped as a contract revert by viem.
    const invalidGetter =
      error instanceof BaseError &&
      error.walk((cause) =>
        cause instanceof ContractFunctionZeroDataError ||
        cause instanceof AbiDecodingDataSizeTooSmallError ||
        cause?.code === ExecutionRevertedError.code ||
        /^execution reverted\b/i.test(cause?.details ?? ''),
      );
    if (invalidGetter) throw new NotBrainPQVaultError();
    throw error;
  }
}

export async function lookupOwnerVault(client, keys, deployment) {
  const d = await verifyFactory(client, deployment);
  const address = await checkedPrediction(client, keys, d);
  const code = await client.getCode({ address });
  if (code === undefined || code === '0x') return { address, vault: null };
  return { address, vault: await inspectDeployed(client, address, d, keys) };
}

export async function inspectVault(client, input, deployment = deploymentFor(client?.chain?.id ?? DEFAULT_NETWORK.id)) {
  const address = checkedAddress(input);
  const d = await verifyFactory(client, deployment);
  const code = await client.getCode({ address });
  if (code === undefined || code === '0x') throw new NotBrainPQVaultError(true);
  if (!code) throw new Error('Could not read the vault bytecode.');
  return inspectDeployed(client, address, d);
}

async function inspectDeployed(client, address, d, expectedKeys) {
  const [slhKeyHash, mlKeyHash, nonce, slh, ml] = await Promise.all(
    ['slhKeyHash', 'mlKeyHash', 'nonce', 'slhVerifier', 'mlVerifier'].map((name) =>
      readVaultField(client, address, name),
    ),
  );
  if (
    slhKeyHash === zeroHash ||
    mlKeyHash === zeroHash ||
    getAddress(slh) !== getAddress(d.slhVerifier) ||
    getAddress(ml) !== getAddress(d.mlVerifier) ||
    (expectedKeys ? slhKeyHash !== expectedKeys.slhKeyHash || mlKeyHash !== expectedKeys.mlKeyHash
      : (await checkedPrediction(client, { slhKeyHash, mlKeyHash }, d)) !== address)
  ) {
    throw new NotBrainPQVaultError();
  }
  return { address, slhKeyHash, mlKeyHash, nonce };
}

async function gasPayer(provider, chainId, { account, signal }) {
  signal?.throwIfAborted();
  if (!provider?.request) throw new Error('Connect an Ethereum wallet to pay network gas.');
  const payer = account ? checkedAddress(account) : await connectWallet(provider);
  if ((await provider.request({ method: 'eth_chainId' })) !== toHex(chainId))
    throw new Error(`Switch your wallet to ${networkName(chainId)}.`);
  return payer;
}

async function send(client, provider, from, to, data, expectedChainId, signal) {
  signal?.throwIfAborted();
  const tx = { account: from, to, data, value: 0n };
  await client.call(tx);
  const gas = transactionGas(await client.estimateGas(tx), expectedChainId);
  const [accounts, chainId] = await Promise.all([
    provider.request({ method: 'eth_accounts' }),
    provider.request({ method: 'eth_chainId' }),
  ]);
  if (
    chainId !== toHex(expectedChainId) ||
    !accounts.length ||
    checkedAddress(accounts[0]) !== from
  ) {
    throw new Error('The wallet account or network changed. Review the transaction again.');
  }
  signal?.throwIfAborted();
  return hex(
    await provider.request({
      method: 'eth_sendTransaction',
      params: [
        {
          chainId,
          from,
          to,
          data,
          value: '0x0',
          gas: toHex(gas),
        },
      ],
    }),
    32,
    'transaction hash',
  );
}

// A wallet can wrap a call in its own contract, so only the expected event proves the effect.
function emitted(receipt, address, abi, eventName, matches) {
  return receipt.logs.some((log) => {
    if (getAddress(log.address) !== getAddress(address)) return false;
    try {
      return matches(decodeEventLog({ abi, eventName, topics: log.topics, data: log.data }).args);
    } catch {
      return false;
    }
  });
}

export async function createVault(
  client,
  provider,
  keys,
  deployment = deploymentFor(client?.chain?.id ?? DEFAULT_NETWORK.id),
  wallet = {},
) {
  const d = await verifyFactory(client, deployment);
  const args = commitments(keys);
  const address = await checkedPrediction(client, keys, d);
  const code = await client.getCode({ address });
  if (code && code !== '0x') throw new Error('This vault already exists. Open it instead.');
  const rawMLKey = hex(keys.mlKey, 1312, 'ML public key');
  if (mlKeyCommitment(rawMLKey) !== args[1]) throw new Error('The ML public key and commitment differ.');
  const payer = await gasPayer(provider, d.chainId, wallet);
  const data = encodeFunctionData({ abi: factoryAbi, functionName: 'createVault', args: [...args, rawMLKey] });
  const hash = await send(client, provider, payer, d.factory, data, d.chainId, wallet.signal);
  wallet.onSubmitted?.(hash);
  const receipt = await client.waitForTransactionReceipt({ hash, signal: wallet.signal });
  const created = emitted(
    receipt,
    d.factory,
    factoryAbi,
    'VaultCreated',
    (event) =>
      getAddress(event.vault) === address &&
      event.slhKeyHash === args[0] &&
      event.mlKeyHash === args[1],
  );
  if (receipt.status !== 'success' || !created)
    throw new Error('The confirmed transaction did not create the expected vault.');
  return { address, hash: receipt.transactionHash, blockNumber: receipt.blockNumber };
}

export function normalizeWithdrawal(input) {
  if (!input || ![0, 1, 2, 3, '0', '1', '2', '3'].includes(input.kind))
    throw new Error('Choose a supported asset type.');
  const { kind, token, recipient, amount, tokenId, nonce, deadline } = input;
  const w = {
    kind: Number(kind),
    token: checkedAddress(token, true),
    recipient: checkedAddress(recipient),
    amount: uint(amount),
    tokenId: uint(tokenId),
    nonce: uint(nonce),
    deadline: uint(deadline),
  };
  if (
    w.amount === '0' ||
    w.deadline === '0' ||
    (w.kind === 0) !== (w.token === zeroAddress) ||
    (w.kind < 2 && w.tokenId !== '0') ||
    (w.kind === 2 && w.amount !== '1')
  )
    throw new Error('Invalid fields for this asset type.');
  return w;
}

export function withdrawalDigest(vault, withdrawal, chainId = DEFAULT_NETWORK.id) {
  return hashTypedData({
    domain: {
      name: 'BrainPQVault',
      version: '1',
      chainId,
      verifyingContract: checkedAddress(vault),
    },
    types: { Withdrawal: fields },
    primaryType: 'Withdrawal',
    message: normalizeWithdrawal(withdrawal),
  });
}

export function makeSignedWithdrawal(vault, withdrawal, proofs, chainId = DEFAULT_NETWORK.id) {
  const w = normalizeWithdrawal(withdrawal);
  const address = checkedAddress(vault);
  return {
    chainId,
    vault: address,
    withdrawal: w,
    digest: withdrawalDigest(address, w, chainId),
    slhKey: hex(proofs.slhKey, 32, 'SLH public key'),
    mlKey: hex(proofs.mlKey, 1312, 'ML public key'),
    slhSignature: hex(proofs.slhSignature, 7856, 'SLH signature'),
    mlSignature: hex(proofs.mlSignature, 2420, 'ML signature'),
  };
}

export function verifySignedWithdrawal(signed, expectedChainId = DEFAULT_NETWORK.id) {
  if (signed.chainId !== expectedChainId)
    throw new Error(`This withdrawal does not belong to ${networkName(expectedChainId)}.`);
  const verified = makeSignedWithdrawal(signed.vault, signed.withdrawal, signed, expectedChainId);
  if (verified.digest !== signed.digest)
    throw new Error('The withdrawal fields do not match the signed digest.');
  const message = hexToBytes(verified.digest);
  if (
    !slh_dsa_sha2_128s.verify(
      hexToBytes(verified.slhSignature),
      message,
      hexToBytes(verified.slhKey),
    ) ||
    !ml_dsa44.verify(hexToBytes(verified.mlSignature), message, hexToBytes(verified.mlKey))
  ) {
    throw new Error('The authorization signatures are invalid.');
  }
  return verified;
}

export async function submitWithdrawal(
  client,
  provider,
  input,
  deployment = deploymentFor(client?.chain?.id ?? DEFAULT_NETWORK.id),
  wallet = {},
) {
  const d = official(deployment);
  const p = verifySignedWithdrawal(input, d.chainId);
  const v = await inspectVault(client, p.vault, d);
  const prepared = prepareMLKey(p.mlKey);
  if (v.slhKeyHash !== keccak256(p.slhKey) || v.mlKeyHash !== keccak256(prepared))
    throw new Error('The signatures belong to a different vault.');
  if (v.nonce !== BigInt(p.withdrawal.nonce))
    throw new Error('The vault nonce changed. Prepare a fresh withdrawal.');
  const onchain = await client.readContract({
    address: p.vault,
    abi: vaultAbi,
    functionName: 'withdrawalDigest',
    args: [p.withdrawal],
  });
  if (onchain !== p.digest)
    throw new Error('The contract and client disagree on the withdrawal digest.');
  if ((await client.getBlock()).timestamp > BigInt(p.withdrawal.deadline))
    throw new Error('The authorization has expired.');
  const payer = await gasPayer(provider, d.chainId, wallet);
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: 'withdraw',
    args: [p.withdrawal, p.slhKey, p.slhSignature, toHex(prepared), p.mlSignature],
  });
  return send(client, provider, payer, p.vault, data, d.chainId, wallet.signal);
}

export function withdrawalConfirmationError(receipt, signed, replacementReason) {
  const w = signed.withdrawal;
  if (
    receipt.status === 'success' &&
    emitted(
      receipt,
      signed.vault,
      vaultAbi,
      'Withdrawn',
      (event) =>
        event.nonce === BigInt(w.nonce) &&
        event.kind === w.kind &&
        getAddress(event.token) === w.token &&
        getAddress(event.recipient) === w.recipient &&
        event.amount === BigInt(w.amount) &&
        event.tokenId === BigInt(w.tokenId),
    )
  ) return '';

  if (replacementReason === 'cancelled') return 'Your wallet cancelled the transaction.';
  if (replacementReason === 'replaced')
    return 'Your wallet replaced the transaction. Check its details before preparing another transfer.';
  if (receipt.status !== 'success') return 'The transfer reverted on the selected network.';
  return 'The confirmed transaction did not make this transfer. Check it in your wallet before preparing another.';
}
