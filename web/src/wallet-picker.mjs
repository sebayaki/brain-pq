// SPDX-License-Identifier: MIT
import { icon } from './icons.mjs';
import { DEFAULT_NETWORK } from './network.mjs';

function mobileLandingPage() {
  const mobile =
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!mobile) return '';
  if (location.origin === 'https://brainpq.sebayaki.com') return 'https://brainpq.sebayaki.com/';
  if (
    location.origin === 'https://sebayaki.github.io' &&
    /^\/brain-pq(?:\/|$)/.test(location.pathname)
  )
    return 'https://sebayaki.github.io/brain-pq/';
  return '';
}

export function walletPickerMarkup(purpose, { landing, offline, paymentLink, network = DEFAULT_NETWORK }) {
  const creation = purpose === 'create';
  const donation = purpose === 'donate';
  const guidance = donation
    ? 'Enable your browser wallet, or copy the address in the tip window to send from another wallet.'
    : landing
    ? creation
      ? 'Open BrainPQ in your wallet app to start a new session.'
      : 'Open BrainPQ in your wallet app, unlock your vault, and enter the transfer again.'
    : offline
      ? 'Open this file in a desktop browser with your wallet extension enabled. The extension may need permission to access local files.'
      : 'Enable a wallet extension in this browser, or open BrainPQ in the browser inside your mobile wallet.';
  return `<header>
      <h2 id="wallet-picker-title" tabindex="-1" autofocus>Choose a wallet</h2>
      <button type="button" class="pf-close" aria-label="Close wallet chooser">${icon('close', 18)}</button>
    </header>
    <p id="wallet-picker-purpose">${
      donation
        ? 'Choose the wallet to send your tip on Ethereum mainnet.'
        : purpose === 'switch'
        ? `Choose the wallet to switch to ${network.name}.`
        : creation
        ? 'The wallet you choose pays only network gas to create this vault.'
        : `This wallet pays network gas on ${network.name} to submit your signed withdrawal.`
    }</p>
    <div class="wallet-options" role="group" aria-label="Available wallets"></div>
    <div class="wallet-empty"><strong>No wallet detected</strong><p>${guidance}</p>
      ${
        landing && donation
          ? `<div class="wallet-app-links"><a rel="noreferrer noopener" href="${paymentLink}">Open MetaMask app ${icon('upRight', 15)}</a></div>`
          : landing
          ? `<div class="wallet-app-links">
        <a rel="noreferrer noopener" referrerpolicy="no-referrer" href="https://link.metamask.io/dapp/${landing.slice('https://'.length)}">Open in MetaMask ${icon('upRight', 15)}</a>
        <a rel="noreferrer noopener" referrerpolicy="no-referrer" href="https://link.trustwallet.com/open_url?coin_id=60&amp;url=${encodeURIComponent(landing)}">Open in Trust Wallet ${icon('upRight', 15)}</a>
      </div>`
          : ''
      }
      <button type="button" class="pf-button pf-quiet">Check again</button></div>
    <p class="pf-sr" role="status"></p>`;
}

export function chooseWallet(registry, { signal, purpose, paymentLink, network } = {}) {
  if (signal?.aborted || document.querySelector('dialog.wallet-picker[open]')) {
    return Promise.resolve(null);
  }
  const dialog = document.createElement('dialog');
  dialog.className = 'portfolio-dialog wallet-picker';
  dialog.setAttribute('aria-labelledby', 'wallet-picker-title');
  dialog.setAttribute('aria-describedby', 'wallet-picker-purpose');
  dialog.innerHTML = walletPickerMarkup(purpose, {
    landing: mobileLandingPage(),
    paymentLink, network,
    offline: location.protocol === 'file:',
  });
  const options = dialog.querySelector('.wallet-options');
  const empty = dialog.querySelector('.wallet-empty');
  const refresh = empty.querySelector('button');
  const status = dialog.querySelector('[role="status"]');
  const title = dialog.querySelector('h2');

  return new Promise((resolve) => {
    let refreshTimer;
    const rowIcons = new WeakMap();
    function render() {
      const wallets = registry.list();
      const focusedId = document.activeElement?.dataset.walletId;
      const focusWasInEmpty = empty.contains(document.activeElement);
      const existing = new Map([...options.children].map((row) => [row.dataset.walletId, row]));
      for (const [index, wallet] of wallets.entries()) {
        let row = existing.get(wallet.id);
        if (!row) {
          row = document.createElement('button');
          row.type = 'button';
          row.dataset.walletId = wallet.id;
          row.className = 'wallet-option';
          row.innerHTML = `<span class="wallet-avatar" aria-hidden="true"><span></span></span><span class="wallet-name" dir="auto"></span>${icon('arrow', 18)}`;
        }
        existing.delete(wallet.id);
        const avatar = row.firstElementChild;
        const initials = wallet.name.match(/[\p{L}\p{N}]+/gu) || ['W'];
        avatar.firstElementChild.textContent = (
          initials.length > 1
            ? [...initials[0]][0] + [...initials[1]][0]
            : [...initials[0]].slice(0, 2).join('')
        ).toUpperCase();
        if (rowIcons.get(row) !== wallet.icon) {
          avatar.querySelector('img')?.remove();
          rowIcons.set(row, wallet.icon);
          if (wallet.icon) {
            const img = new Image();
            img.alt = '';
            img.addEventListener('error', () => img.remove(), { once: true });
            img.src = wallet.icon;
            avatar.append(img);
          }
        }
        row.querySelector('.wallet-name').textContent = wallet.name;
        row.onclick = () => finish(wallet);
        if (options.children[index] !== row)
          options.insertBefore(row, options.children[index] || null);
      }
      for (const row of existing.values()) row.remove();
      options.hidden = !wallets.length;
      empty.hidden = !!wallets.length;
      if (focusedId || (focusWasInEmpty && wallets.length)) {
        const next = [...options.children].find((row) => row.dataset.walletId === focusedId);
        (next || options.firstElementChild || refresh).focus({ preventScroll: true });
      }
      if (wallets.length) {
        status.textContent = `${wallets.length} ${wallets.length === 1 ? 'wallet' : 'wallets'} available.`;
      }
    }
    const unsubscribe = registry.subscribe(render);
    const cancel = () => finish(null);
    function finish(wallet) {
      clearTimeout(refreshTimer);
      unsubscribe();
      signal?.removeEventListener('abort', cancel);
      dialog.removeEventListener('close', cancel);
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(wallet);
    }
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      cancel();
    });
    dialog.addEventListener('close', cancel);
    dialog.querySelector('.pf-close').addEventListener('click', cancel);
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const { top, right, bottom, left } = dialog.getBoundingClientRect();
      if (
        event.clientX < left ||
        event.clientX > right ||
        event.clientY < top ||
        event.clientY > bottom
      )
        cancel();
    });
    refresh.addEventListener('click', () => {
      if (refreshTimer) return;
      refresh.textContent = 'Checking…';
      status.textContent = '';
      registry.refresh();
      render();
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refresh.textContent = 'Check again';
        if (!registry.list().length) status.textContent = 'Still no wallet detected.';
      }, 600);
    });
    signal?.addEventListener('abort', cancel, { once: true });
    document.body.append(dialog);
    registry.refresh();
    render();
    dialog.showModal();
    title.focus({ preventScroll: true });
  });
}
