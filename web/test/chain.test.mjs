// SPDX-License-Identifier: MIT
import { mlKeyCommitment, prepareMLKey } from '../src/prepared-ml-key.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import mlCommitmentVector from '../../contracts/test/fixtures/mldsa44-commitment.json' with { type: 'json' };
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import {
  bytesToHex,
  createPublicClient,
  custom,
  hexToBytes,
  encodeAbiParameters,
  encodeEventTopics,
  decodeAbiParameters,
  getAddress,
  keccak256,
  parseAbiItem,
  zeroAddress,
} from 'viem';
import { DEFAULT_NETWORK as NETWORK } from '../src/network.mjs';
const CHAIN_HEX = '0x' + NETWORK.id.toString(16);
import {
  NotBrainPQVaultError,
  withdrawalConfirmationError,
  createVault,
  inspectVault,
  makeSignedWithdrawal,
  normalizeWithdrawal,
  verifySignedWithdrawal,
  predictVault,
  publicClient,
  submitWithdrawal,
  withdrawalDigest,
} from '../src/chain.mjs';

const vault = '0x4FE00759A87bF3646bB124C73d9Ae61055D9D16D';
const recipient = '0x000000000000000000000000000000000000b200';
const withdrawal = {
  kind: 0,
  token: zeroAddress,
  recipient,
  amount: '123',
  tokenId: '0',
  nonce: '0',
  deadline: '1900000000',
};
const reference = '0xea3b87366228c35eb7d76eb00ff0a7910bcb18cc50a054a77caa21ff8a843b92';
const fixture = await readFile(
  new URL('../../contracts/test/fixtures/hybrid-withdrawal.bin', import.meta.url),
);
const bytes = (start, end) => '0x' + fixture.subarray(start, end).toString('hex');
const proofs = {
  slhKey: bytes(0, 32),
  slhSignature: bytes(32, 7888),
  mlKey: bytes(7888, 9200),
  mlSignature: bytes(9200),
};
test('prepared key commitment matches the independent Python fixture', () => {
  assert.equal(mlKeyCommitment(proofs.mlKey), '0x6fd59fb82825a4c9a798c6a27df7b5d761532e9d8ed12eb2ae4e665b041b404d');
  for (const byte of ['00', 'ff']) assert.throws(() => prepareMLKey('0x' + byte.repeat(1312)), /registration/);
});
const keys = { mlKey: proofs.mlKey, slhKeyHash: keccak256(proofs.slhKey), mlKeyHash: mlKeyCommitment(proofs.mlKey) };

test('browser and Solidity match the same prepared ML public key commitment', async () => {
  const keyAndSignature = await readFile(new URL('../../contracts/test/fixtures/mldsa44.bin', import.meta.url));
  const rawPublicKey = keyAndSignature.subarray(0, 1312);
  assert.equal(mlKeyCommitment(bytesToHex(rawPublicKey)), mlCommitmentVector.preparedKeyHash);
});

test('matches the independently signed Solidity fork withdrawal digest', () => {
  assert.equal(withdrawalDigest(vault, withdrawal, 1), reference);
  assert.notEqual(withdrawalDigest(vault, withdrawal), reference);
  const pkg = makeSignedWithdrawal(vault, withdrawal, proofs, 1);
  assert.throws(() => verifySignedWithdrawal(pkg), /Sepolia/);
  const verifyMainnet = (input) => verifySignedWithdrawal(input, 1);
  assert.deepEqual(verifyMainnet(pkg), pkg);
  assert.throws(
    () => verifyMainnet({ ...pkg, withdrawal: { ...withdrawal, amount: '124' } }),
    /digest/,
  );
  assert.throws(() => verifyMainnet({ ...pkg, chainId: 2 }), /mainnet/);
  assert.throws(() => verifyMainnet({ ...pkg, mlSignature: '0xaabb' }), /ML signature/);
  assert.throws(
    () => verifyMainnet({ ...pkg, mlSignature: '0x' + '00'.repeat(2420) }),
    /signatures are invalid/,
  );
});

test('enforces canonical integer widths and asset shapes for withdrawals', () => {
  for (const invalid of [1.25, Number.MAX_SAFE_INTEGER + 1, 1n << 256n, '012', '-1', true]) {
    assert.throws(() => normalizeWithdrawal({ ...withdrawal, amount: invalid }));
  }
  for (const invalid of [
    { recipient: zeroAddress },
    { kind: 1 },
    { tokenId: 2 },
    { deadline: 0 },
    { kind: 2, token: recipient, amount: 2 },
  ]) {
    assert.throws(() => normalizeWithdrawal({ ...withdrawal, ...invalid }));
  }
  assert.equal(
    normalizeWithdrawal({ ...withdrawal, kind: '2', token: recipient, amount: 1, tokenId: 5n })
      .tokenId,
    '5',
  );
});

test('unreleased build disables prediction, creation and broadcast before any RPC call', async () => {
  assert.throws(() => predictVault(keys, null), /not been released/);
  await assert.rejects(createVault(null, null, keys, null), /not been released/);
  await assert.rejects(inspectVault(null, vault, null), /not been released/);
  await assert.rejects(
    submitWithdrawal(null, null, makeSignedWithdrawal(vault, withdrawal, proofs), null),
    /not been released/,
  );
});

const addr = (n) => getAddress('0x' + n.toString(16).padStart(40, '0'));
const txHash = '0x' + 'da'.repeat(32);
function setup(pair = keys, chainId = NETWORK.id) {
  const hash = keccak256('0x6010');
  const d = {
    chainId,
    factory: addr(1),
    slhVerifier: addr(2),
    mlVerifier: addr(3),
    keccakHelper: addr(6),
    helperCodeHash: hash,
    factoryCodeHash: hash,
    slhCodeHash: hash,
    mlCodeHash: hash,
    vaultCreationCode: '0x60aa',
    fromBlock: 100n,
  };
  const predicted = predictVault(pair, d);
  const values = {
    slhVerifier: d.slhVerifier,
    mlVerifier: d.mlVerifier,
    predictVault: predicted,
    ...pair,
    nonce: 0n,
    withdrawalDigest: withdrawalDigest(predicted, withdrawal, chainId),
  };
  const calls = [];
  const client = {
    getChainId: async () => chainId,
    getCode: async () => '0x6010',
    readContract: async ({ functionName }) => values[functionName],
    getBlock: async () => ({ timestamp: 5n }),
    call: async (tx) => {
      calls.push(['simulate', tx]);
    },
    estimateGas: async () => 123000n,
  };
  const provider = {
    request: async ({ method, params }) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [addr(4)];
      if (method === 'eth_chainId') return '0x' + chainId.toString(16);
      if (method === 'eth_sendTransaction') {
        calls.push(['send', params[0]]);
        return txHash;
      }
      throw Error('Unexpected method.');
    },
  };
  return { d, client, provider, predicted, values, calls };
}

test('distinguishes undeployed and unrelated addresses from a failed verification', async () => {
  const { client, d, predicted } = setup();
  await assert.rejects(
    inspectVault({ ...client, getCode: ({ address }) => address === predicted ? undefined : '0x6010' }, predicted, d),
    (err) => err instanceof NotBrainPQVaultError && err.undeployed,
  );
  const invalidVault = (err) => err instanceof NotBrainPQVaultError && !err.undeployed;
  const wrongVerifier = {
    ...client,
    readContract: (call) => call.address === predicted && call.functionName === 'slhVerifier'
      ? d.mlVerifier : client.readContract(call),
  };
  await assert.rejects(inspectVault(wrongVerifier, predicted, d), invalidVault);
  await assert.rejects(inspectVault(client, addr(56), d), invalidVault);

  // Exercise the same ABI decoding and nested RPC errors as a real viem client.
  function reader(reply, target = predicted) {
    const rpc = createPublicClient({ transport: custom({ request: reply }, { retryCount: 0 }) });
    return { ...client, readContract: (call) =>
      call.address === target ? rpc.readContract(call) : client.readContract(call),
    };
  }
  for (const result of ['0x', '0x1234']) {
    await assert.rejects(inspectVault(reader(async () => result), predicted, d), invalidVault);
  }
  const revert = async () => { throw Object.assign(new Error('execution reverted'), { code: 3 }); };
  await assert.rejects(inspectVault(reader(revert), predicted, d), invalidVault);
  const unavailable = async () => {
    throw Object.assign(new Error('upstream unavailable'), { code: -32603 });
  };
  const operationalFailure = (err) => !(err instanceof NotBrainPQVaultError);
  await assert.rejects(inspectVault(reader(unavailable), predicted, d), operationalFailure);
  await assert.rejects(inspectVault(reader(revert, d.factory), predicted, d), operationalFailure);
});

test('checks official factory, provenance, nonce, commitments, simulation and wallet state before submission', async () => {
  const slh = slh_dsa_sha2_128s.keygen();
  const ml = ml_dsa44.keygen();
  const slhKey = bytesToHex(slh.publicKey);
  const mlKey = bytesToHex(ml.publicKey);
  const { d, client, provider, predicted, values, calls } = setup({
    slhKeyHash: keccak256(slhKey),
    mlKeyHash: mlKeyCommitment(mlKey),
  });
  const message = hexToBytes(withdrawalDigest(predicted, withdrawal));
  const pkg = makeSignedWithdrawal(predicted, withdrawal, {
    slhKey,
    mlKey,
    slhSignature: bytesToHex(slh_dsa_sha2_128s.sign(message, slh.secretKey)),
    mlSignature: bytesToHex(ml_dsa44.sign(message, ml.secretKey)),
  });
  assert.equal(await submitWithdrawal(client, provider, pkg, d), txHash);
  assert.equal(calls[0][0], 'simulate');
  assert.equal(calls[1][1].to, predicted);
  assert.equal(calls[1][1].value, '0x0');
  assert.equal(calls[1][1].chainId, CHAIN_HEX);
  await assert.rejects(submitWithdrawal(client, provider, pkg, { ...d, chainId: 1 }), /mainnet/);
  await assert.rejects(
    submitWithdrawal({ ...client, getChainId: async () => 1 }, provider, pkg, d),
    /Connect to Sepolia/,
  );
  assert.equal(calls[1][1].data, calls[0][1].data);
  const [, , , submittedKey] = decodeAbiParameters(
    [{ type: 'uint256[7]' }, ...Array(4).fill({ type: 'bytes' })],
    '0x' + calls[1][1].data.slice(10),
  );
  assert.equal(submittedKey, bytesToHex(prepareMLKey(mlKey)));
  values.nonce = 1n;
  await assert.rejects(submitWithdrawal(client, provider, pkg, d), /nonce changed/);
  values.nonce = 0n;
  await assert.rejects(inspectVault(client, addr(56), d), /does not belong/);
  await assert.rejects(
    submitWithdrawal(
      client,
      {
        request: async ({ method }) =>
          method === 'eth_chainId'
            ? CHAIN_HEX
            : method === 'eth_requestAccounts'
              ? [addr(4)]
              : [addr(5)],
      },
      pkg,
      d,
    ),
    /account or network changed/,
  );
  const mainnet = setup({ slhKeyHash: keccak256(slhKey), mlKeyHash: mlKeyCommitment(mlKey) }, 1);
  const mainMessage = hexToBytes(withdrawalDigest(mainnet.predicted, withdrawal, 1));
  const mainPackage = makeSignedWithdrawal(mainnet.predicted, withdrawal, {
    slhKey, mlKey, slhSignature: bytesToHex(slh_dsa_sha2_128s.sign(mainMessage, slh.secretKey)),
    mlSignature: bytesToHex(ml_dsa44.sign(mainMessage, ml.secretKey)),
  }, 1);
  await assert.rejects(submitWithdrawal({ ...mainnet.client, estimateGas: async () => 1n << 25n }, mainnet.provider, mainPackage, mainnet.d), /gas limit/);
  await assert.rejects(
    submitWithdrawal({ ...client, getCode: async () => '0x6000' }, provider, pkg, d),
    /bytecode/,
  );
  assert.equal(calls.filter(([type]) => type === 'send').length, 1);
});

test('duplicate creation stops before preparing a key or contacting a wallet', async () => {
  const { d, client, calls } = setup();
  const commitments = { slhKeyHash: keys.slhKeyHash, mlKeyHash: keys.mlKeyHash };
  await assert.rejects(createVault(client, null, commitments, d), /vault already exists/);
  assert.deepEqual(calls, []);
});

test('creation sends zero ETH and requires the expected factory event on a successful receipt', async () => {
  const { d, client, provider, predicted, calls } = setup();
  client.getCode = async ({ address }) => (address === predicted ? '0x' : '0x6010');
  const event = parseAbiItem(
    'event VaultCreated(address indexed vault,bytes32 indexed slhKeyHash,bytes32 indexed mlKeyHash)',
  );
  const topics = encodeEventTopics({
    abi: [event],
    eventName: 'VaultCreated',
    args: { vault: predicted, ...keys },
  });
  let submittedHash;
  client.waitForTransactionReceipt = async ({ hash }) => {
    assert.equal(submittedHash, hash);
    return {
      status: 'success',
      transactionHash: txHash,
      blockNumber: 100n,
      logs: [{ address: d.factory, topics, data: '0x' }],
    };
  };
  assert.deepEqual(await createVault(client, provider, keys, d, { onSubmitted(hash) { submittedHash = hash; } }), {
    address: predicted,
    hash: txHash,
    blockNumber: 100n,
  });
  assert.equal(calls[0][1].value, 0n);
  assert.equal(calls[1][1].value, '0x0');
  const submitted = decodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes' }], '0x' + calls[1][1].data.slice(10),
  );
  assert.deepEqual(submitted, [keys.slhKeyHash, keys.mlKeyHash, proofs.mlKey]);
  client.waitForTransactionReceipt = async () => ({ status: 'success', logs: [] });
  await assert.rejects(createVault(client, provider, keys, d), /expected vault/);
});

test('a transfer is confirmed only by the vault event for the signed withdrawal', () => {
  const signed = { vault, withdrawal: normalizeWithdrawal(withdrawal) };
  const event = parseAbiItem(
    'event Withdrawn(uint256 indexed nonce,uint8 kind,address indexed token,address indexed recipient,uint256 amount,uint256 tokenId)',
  );
  const log = (address, changed = {}) => {
    const w = { ...withdrawal, ...changed };
    return {
      address,
      topics: encodeEventTopics({
        abi: [event],
        eventName: 'Withdrawn',
        args: { nonce: BigInt(w.nonce), token: w.token, recipient: w.recipient },
      }),
      data: encodeAbiParameters(
        [{ type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }],
        [w.kind, BigInt(w.amount), BigInt(w.tokenId)],
      ),
    };
  };
  const error = (logs, status = 'success', reason) =>
    withdrawalConfirmationError({ status, logs }, signed, reason);
  // A replacement batch can change the outer calldata and still execute the signed withdrawal.
  const batch = [log(addr(9)), log(vault)];
  assert.equal(error(batch), '');
  assert.equal(error(batch, 'success', 'replaced'), '');
  assert.equal(error(batch, 'success', 'repriced'), '');
  assert.match(error([], 'success', 'cancelled'), /cancelled/);
  assert.match(error([log(vault, { amount: '124' })], 'success', 'replaced'), /replaced/);
  assert.match(error([log(vault)], 'reverted'), /reverted/);
  for (const logs of [
    [],
    [log(addr(9))],
    [log(vault, { nonce: '1' })],
    [log(vault, { amount: '124' })],
    [log(vault, { recipient: addr(9) })],
  ]) {
    assert.match(error(logs), /did not make this transfer/);
  }
});

test('reads untrusted contracts without following offchain lookups', () => {
  assert.equal(publicClient().ccipRead, false);
});

test('pins the chosen gas account and stops before broadcast when a vault is closed', async () => {
  const { d, client, predicted, calls } = setup();
  client.getCode = async ({ address }) => (address === predicted ? '0x' : '0x6010');
  const action = new AbortController();
  const wallet = { account: addr(4), signal: action.signal };
  let active = addr(5);
  const provider = {
    async request({ method }) {
      if (method === 'eth_chainId') return CHAIN_HEX;
      if (method === 'eth_accounts') return [active];
      assert.fail('The selected wallet should neither reconnect nor broadcast.');
    },
  };
  await assert.rejects(
    createVault(client, provider, keys, d, wallet),
    /account or network changed/,
  );
  active = wallet.account;
  client.estimateGas = async () => {
    action.abort();
    return 120000n;
  };
  await assert.rejects(createVault(client, provider, keys, d, wallet), { name: 'AbortError' });
  assert.ok(calls.every(([kind]) => kind === 'simulate'));
});
