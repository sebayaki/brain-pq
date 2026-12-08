// SPDX-License-Identifier: MIT
import { getAddress, zeroAddress } from 'viem';
import { NETWORK, RPC_URLS } from './network.mjs';

const brands = [
  ['Rabby', 'isRabby'],
  ['Coinbase Wallet', 'isCoinbaseWallet'],
  ['Phantom', 'isPhantom'],
  ['Trust Wallet', 'isTrustWallet', 'isTrust'],
  ['OKX Wallet', 'isOkxWallet', 'isOKExWallet'],
  ['Zerion', 'isZerion'],
  ['Brave Wallet', 'isBraveWallet'],
  ['Rainbow', 'isRainbow'],
  // Several wallets also set this flag for compatibility.
  ['MetaMask', 'isMetaMask'],
];
const supportsRequests = (provider) => typeof provider?.request === 'function';

export function createWalletDiscovery(target = window) {
  const listeners = new Set();
  const announced = new Map();
  const uuids = new Set();
  const ids = new WeakMap();
  let sequence = 0;
  let entries = [];

  function update() {
    const choices = new Map(announced);
    function add(provider, hint = '', root = false) {
      if (!supportsRequests(provider) || choices.has(provider)) return;
      const brand =
        hint || brands.find(([, ...flags]) => flags.some((flag) => provider[flag]))?.[0];
      // A default provider can be a forwarding shim over one of the named wallets.
      if (root && choices.size && (!brand || [...choices.values()].some((e) => e.name === brand)))
        return;
      choices.set(provider, { name: brand || 'Browser wallet', icon: '' });
    }
    add(target.coinbaseWalletExtension, 'Coinbase Wallet');
    add(target.phantom?.ethereum, 'Phantom');
    add(target.trustwallet?.ethereum || target.trustwallet, 'Trust Wallet');
    add(target.okxwallet?.ethereum || target.okxwallet, 'OKX Wallet');
    add(target.rabby?.ethereum || target.rabby, 'Rabby');
    const root = target.ethereum;
    if (Array.isArray(root?.providers) && root.providers.some(supportsRequests)) {
      for (const provider of root.providers) add(provider);
    } else {
      add(root, '', true);
    }

    const next = [...choices].map(([provider, info]) => {
      if (!ids.has(provider)) ids.set(provider, 'wallet-' + ++sequence);
      return { ...info, id: ids.get(provider), provider };
    });
    if (
      entries.length === next.length &&
      entries.every(
        (e, i) => e.id === next[i].id && e.name === next[i].name && e.icon === next[i].icon,
      )
    )
      return;
    entries = next;
    for (const listener of listeners) listener();
  }
  function announce({ detail }) {
    const { info, provider } = detail || {};
    if (
      !supportsRequests(provider) ||
      announced.has(provider) ||
      typeof info?.name !== 'string' ||
      typeof info.uuid !== 'string' ||
      !info.uuid ||
      uuids.has(info.uuid)
    )
      return;
    const name = info.name
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim()
      .slice(0, 64);
    if (!name) return;
    // An extension icon is displayed only in an <img>; never fetch a remote URL.
    const icon =
      typeof info.icon === 'string' &&
      info.icon.length <= 262144 &&
      /^data:image\/(?:png|jpeg|webp|gif|svg\+xml)(?:[;,])/i.test(info.icon)
        ? info.icon
        : '';
    uuids.add(info.uuid);
    announced.set(provider, { name, icon });
    update();
  }
  function refresh() {
    target.dispatchEvent(new Event('eip6963:requestProvider'));
    update();
  }
  target.addEventListener('eip6963:announceProvider', announce);
  target.addEventListener('ethereum#initialized', update);
  refresh();
  return {
    list: () => entries,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    destroy() {
      target.removeEventListener('eip6963:announceProvider', announce);
      target.removeEventListener('ethereum#initialized', update);
      listeners.clear();
    },
  };
}

const walletMessages = new Map([
  [4001, 'You closed the wallet request. Try again when you’re ready.'],
  [4100, 'Allow access to an account in the selected wallet, then try again.'],
  [4200, 'The selected wallet does not support this request. Try another wallet.'],
  [-32601, 'The selected wallet does not support this request. Try another wallet.'],
  [-32002, 'A request is waiting in your wallet. Open it and finish or cancel the request.'],
  [4900, 'Your wallet disconnected. Open it and reconnect to continue.'],
  [4901, 'Open your wallet and switch to the requested network, then try again.'],
  [4902, 'Enable the requested network in your wallet, then try again.'],
]);
function walletCode(error) {
  for (let depth = 0; error && depth < 8; depth++) {
    const code = Number(error.code);
    if (walletMessages.has(code)) return code;
    error = error.cause ?? error.data?.originalError;
  }
}
export const walletErrorMessage = (error) => walletMessages.get(walletCode(error)) || '';

// Announce only interactive requests, exactly when the selected provider receives them.
export function withWalletStatus(wallet, network, onStatus) {
  const messages = {
    eth_requestAccounts: `Connect your account in ${wallet.name}…`,
    wallet_switchEthereumChain: `Switch to ${network} in ${wallet.name}…`,
    wallet_addEthereumChain: `Add ${network} in ${wallet.name}…`,
    eth_sendTransaction: `Approve the transaction in ${wallet.name}…`,
  };
  return {
    async request(args) {
      if (messages[args.method]) onStatus(messages[args.method]);
      try {
        return await wallet.provider.request(args);
      } catch (error) {
        const message = walletErrorMessage(error);
        if (message) throw new Error(message, { cause: error });
        throw error;
      }
    },
  };
}

export async function connectWallet(provider) {
  const accounts = await provider.request({ method: 'eth_requestAccounts' });
  if (
    !Array.isArray(accounts) ||
    typeof accounts[0] !== 'string' ||
    !/^0x[\da-f]{40}$/i.test(accounts[0]) ||
    accounts[0].toLowerCase() === zeroAddress
  ) {
    throw new Error('Unlock your wallet and select an account to continue.');
  }
  return getAddress(accounts[0]);
}

// Call only after the user has chosen to submit a transaction on the requested network.
export async function ensureWalletNetwork(provider, signal, network = NETWORK) {
  const chainId = '0x' + network.id.toString(16);
  signal?.throwIfAborted();
  const onNetwork = async () => (await provider.request({ method: 'eth_chainId' })) === chainId;
  const switchNetwork = () => {
    signal?.throwIfAborted();
    return provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId }],
    });
  };
  if (await onNetwork()) return;
  try {
    try {
      await switchNetwork();
    } catch (error) {
      if (walletCode(error) !== 4902) throw error;
      signal?.throwIfAborted();
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId,
            chainName: network.name,
            nativeCurrency: network.nativeCurrency,
            rpcUrls: network.id === NETWORK.id ? RPC_URLS : network.rpcUrls.default.http,
            blockExplorerUrls: [network.blockExplorers.default.url],
          },
        ],
      });
      // Adding a network does not necessarily select it.
      signal?.throwIfAborted();
      if (!(await onNetwork())) await switchNetwork();
    }
  } catch (error) {
    if ([4200, -32601].includes(walletCode(error)))
      throw new Error(`Open your wallet and switch to ${network.name}, then try again.`);
    throw error;
  }
  signal?.throwIfAborted();
  if (!(await onNetwork())) throw new Error(`Switch your wallet to ${network.name} and try again.`);
}
