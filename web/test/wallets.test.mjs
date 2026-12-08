// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWalletDiscovery,
  connectWallet,
  ensureWalletNetwork,
  walletErrorMessage,
  withWalletStatus,
} from '../src/wallets.mjs';
import { DEFAULT_NETWORK as NETWORK } from '../src/network.mjs';
const CHAIN_HEX = '0x' + NETWORK.id.toString(16);
import { walletPickerMarkup } from '../src/wallet-picker.mjs';

const account = '0x00000000000000000000000000000000000000A1';
const wallet = () => ({
  request() {
    assert.fail('Discovery must never call provider.request');
  },
});
function announce(target, provider, name, uuid, icon = '') {
  target.dispatchEvent(
    new CustomEvent('eip6963:announceProvider', {
      detail: { provider, info: { uuid, name, icon, rdns: 'example.wallet' } },
    }),
  );
}

test('the creation wallet chooser quotes only network gas', () => {
  const page = { landing: '', offline: false };
  const creation = walletPickerMarkup('create', page);
  assert.match(creation, /id="wallet-picker-purpose">The wallet you choose pays only network gas to create this vault\.<\/p>/);
  assert.doesNotMatch(creation, /0\.01\b|creation fee/i);
  const withdrawal = walletPickerMarkup('withdraw', page);
  assert.ok(withdrawal.includes(`This wallet pays network gas on ${NETWORK.name} to submit your signed withdrawal.`));
});

test('discovers multiple EIP-6963 wallets without account access and suppresses repeats and the default shim', () => {
  const target = new EventTarget(),
    a = wallet(),
    b = wallet();
  target.ethereum = wallet();
  const svg = 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E';
  target.addEventListener('eip6963:requestProvider', () => {
    announce(target, a, 'Wallet A', 'uuid-a', svg);
    announce(target, b, 'Wallet B', 'uuid-b', 'https://tracking.example/icon.png');
  });
  const registry = createWalletDiscovery(target);
  const [first, second] = registry.list();
  assert.deepEqual(
    registry.list().map((e) => e.name),
    ['Wallet A', 'Wallet B'],
  );
  assert.deepEqual([first.icon, second.icon], [svg, '']);
  let notifications = 0;
  const unsubscribe = registry.subscribe(() => notifications++);
  registry.refresh();
  announce(target, wallet(), 'Duplicate UUID', 'uuid-a');
  assert.equal(notifications, 0);
  assert.equal(registry.list()[0].id, first.id);
  const late = wallet();
  announce(target, late, 'Wallet C', 'uuid-c');
  assert.equal(notifications, 1);
  assert.equal(registry.list().at(-1).provider, late);
  unsubscribe();
  registry.destroy();
  announce(target, wallet(), 'Ignored', 'uuid-d');
  assert.equal(registry.list().length, 3);
});

test('deduplicates late legacy providers and upgrades their names without changing selection identity', () => {
  const target = new EventTarget();
  const phantom = wallet();
  target.phantom = { ethereum: phantom };
  const registry = createWalletDiscovery(target);
  const id = registry.list()[0].id;
  const rabby = { ...wallet(), isMetaMask: true, isRabby: true };
  target.ethereum = { ...wallet(), isMetaMask: true, providers: [rabby, phantom] };
  target.dispatchEvent(new Event('ethereum#initialized'));
  assert.deepEqual(
    registry.list().map((e) => e.name),
    ['Phantom', 'Rabby'],
  );
  announce(target, phantom, 'Phantom Wallet', 'uuid-phantom');
  assert.deepEqual(
    registry.list().map((e) => [e.name, e.provider]),
    [
      ['Phantom Wallet', phantom],
      ['Rabby', rabby],
    ],
  );
  assert.equal(registry.list()[0].id, id);
  registry.destroy();
  const single = new EventTarget();
  single.ethereum = wallet();
  const fallback = createWalletDiscovery(single);
  assert.equal(fallback.list()[0].name, 'Browser wallet');
  fallback.destroy();
});

test('requests only account access on the selected provider and propagates wallet cancellation', async () => {
  const calls = [];
  const provider = {
    request: async ({ method }) => {
      calls.push(method);
      return [account.toLowerCase()];
    },
  };
  const target = new EventTarget();
  target.ethereum = { ...wallet(), providers: [wallet(), provider] };
  const discovery = createWalletDiscovery(target);
  assert.equal(await connectWallet(discovery.list()[1].provider), account);
  assert.deepEqual(calls, ['eth_requestAccounts']);
  const denial = Object.assign(new Error(), { code: 4001 });
  await assert.rejects(
    connectWallet({
      request: async () => {
        throw denial;
      },
    }),
    denial,
  );
  await assert.rejects(connectWallet({ request: async () => [] }), /Unlock your wallet/);
  discovery.destroy();
});

test('shows a wallet prompt only when its interactive request starts', async () => {
  const events = [];
  const provider = withWalletStatus({
    name: 'Test Wallet',
    provider: { request: async ({ method }) => { events.push(method); } },
  }, 'Sepolia', (message) => events.push(message));
  for (const method of ['eth_chainId', 'eth_requestAccounts', 'wallet_addEthereumChain',
    'wallet_switchEthereumChain', 'eth_accounts', 'eth_sendTransaction']) {
    await provider.request({ method });
  }
  assert.deepEqual(events, [
    'eth_chainId', 'Connect your account in Test Wallet…', 'eth_requestAccounts',
    'Add Sepolia in Test Wallet…', 'wallet_addEthereumChain',
    'Switch to Sepolia in Test Wallet…', 'wallet_switchEthereumChain', 'eth_accounts',
    'Approve the transaction in Test Wallet…', 'eth_sendTransaction',
  ]);
});

test('switches to the release network only when needed and rechecks after adding a missing chain', async () => {
  let chain = '0xaa36a7',
    missing = true;
  const calls = [];
  const provider = {
    async request({ method, params }) {
      calls.push(method);
      if (method === 'eth_chainId') return chain;
      if (method === 'wallet_switchEthereumChain') {
        assert.deepEqual(params, [{ chainId: CHAIN_HEX }]);
        if (missing) throw { code: -32603, data: { originalError: { code: 4902 } } };
        chain = CHAIN_HEX;
      } else if (method === 'wallet_addEthereumChain') {
        assert.equal(params[0].chainId, CHAIN_HEX);
        assert.equal(params[0].chainName, NETWORK.name);
        assert.ok(params[0].rpcUrls.every((url) => url.startsWith('https://')));
        missing = false;
      } else assert.fail(method);
    },
  };
  await ensureWalletNetwork(provider);
  assert.deepEqual(calls, [
    'eth_chainId',
    'wallet_switchEthereumChain',
    'wallet_addEthereumChain',
    'eth_chainId',
    'wallet_switchEthereumChain',
    'eth_chainId',
  ]);
  calls.length = 0;
  await ensureWalletNetwork(provider);
  assert.deepEqual(calls, ['eth_chainId']);
  await assert.rejects(
    ensureWalletNetwork({
      request: async ({ method }) => (method === 'eth_chainId' ? '0xaa36a7' : null),
    }),
    /Switch your wallet/,
  );
});

test('never opens a follow-up wallet prompt after cancellation and explains unsupported chain switching', async () => {
  const abort = new AbortController();
  const calls = [];
  await assert.rejects(
    ensureWalletNetwork(
      {
        request: async ({ method }) => {
          calls.push(method);
          if (method === 'eth_chainId') return '0xaa36a7';
          abort.abort();
          throw { code: 4902 };
        },
      },
      abort.signal,
    ),
    { name: 'AbortError' },
  );
  assert.deepEqual(calls, ['eth_chainId', 'wallet_switchEthereumChain']);
  await assert.rejects(
    ensureWalletNetwork({
      request: async ({ method }) => {
        if (method === 'eth_chainId') return '0xaa36a7';
        throw { code: 4200 };
      },
    }),
    /Open your wallet and switch to Ethereum/,
  );
  assert.match(walletErrorMessage({ cause: { code: -32002 } }), /waiting in your wallet/);
  assert.match(walletErrorMessage({ code: 4001 }), /closed the wallet request/);
  assert.match(walletErrorMessage({ code: 4900 }), /reconnect/);
  assert.equal(walletErrorMessage(new Error('Other error')), '');
});
