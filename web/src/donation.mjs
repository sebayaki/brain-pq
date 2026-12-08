// SPDX-License-Identifier: MIT
import { createPublicClient, http, toHex } from 'viem';
import { mainnet } from 'viem/chains';
import { baseUnits } from './transfer-request.mjs';
import { createWalletDiscovery, connectWallet, ensureWalletNetwork, walletErrorMessage, withWalletStatus } from './wallets.mjs';
import { chooseWallet } from './wallet-picker.mjs';

export const RECIPIENT = '0x980Cd99311f3b3264f5dfdCE33D204A8d6d492E4';

export function donationWei(amount) {
  const value = baseUnits(amount, 18);
  if (value === 0n) throw new Error('Enter an amount greater than zero.');
  return value;
}

export async function requestDonation(provider, wei, signal) {
  signal.throwIfAborted();
  const from = await connectWallet(provider);
  await ensureWalletNetwork(provider, signal, mainnet);
  signal.throwIfAborted();
  return provider.request({
    method: 'eth_sendTransaction',
    params: [{ chainId: '0x1', from, to: RECIPIENT, value: toHex(wei) }],
  });
}

export function initDonation(dialog) {
  const find = (id) => dialog.querySelector('#' + id);
  const address = find('donation-recipient');
  const status = find('donation-status');
  const form = find('donation-form');
  const amount = find('donation-amount');
  const submit = find('donation-submit');
  const label = submit.querySelector('span');
  const copy = find('copy-recipient');
  let action;
  address.textContent = RECIPIENT;

  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(RECIPIENT);
      status.textContent = 'Address copied.';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(address);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = 'Address selected. Use your device’s Copy command.';
    }
  });
  amount.addEventListener('input', () => {
    amount.setCustomValidity('');
    status.textContent = '';
  });
  dialog.addEventListener('close', () => {
    action?.abort();
    action = null;
    submit.disabled = copy.disabled = amount.readOnly = false;
    label.textContent = 'Review in wallet';
    form.reset();
    amount.setCustomValidity('');
    status.textContent = '';
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (action) return;
    const entered = amount.value.trim();
    let wei;
    try {
      wei = donationWei(entered);
    } catch (error) {
      amount.setCustomValidity(error.message);
      amount.reportValidity();
      return;
    }
    action = new AbortController();
    const { signal } = action;
    const registry = createWalletDiscovery();
    amount.readOnly = true;
    submit.disabled = copy.disabled = true;
    label.textContent = 'Choose a wallet…';
    status.textContent = '';
    try {
      const wallet = await chooseWallet(registry, {
        purpose: 'donate', signal,
        paymentLink: `https://link.metamask.io/send/${RECIPIENT}@1?value=${wei}`,
      });
      if (!wallet || signal.aborted) return;
      const provider = withWalletStatus(wallet, 'Ethereum mainnet', (message) => {
        if (!signal.aborted) label.textContent = message;
      });
      const hash = await requestDonation(provider, wei, signal);
      if (signal.aborted) return;
      if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('Invalid transaction hash.');
      form.reset();
      label.textContent = 'Waiting for confirmation…';
      const link = document.createElement('a');
      link.href = 'https://etherscan.io/tx/' + hash;
      link.textContent = 'View transaction';
      link.target = '_blank';
      link.rel = 'noreferrer';
      status.append('Tip submitted. ', link);
      const reader = createPublicClient({ chain: mainnet, transport: http() });
      try {
        let replaced = false;
        const receipt = await reader.waitForTransactionReceipt({
          hash, signal, timeout: 90_000,
          onReplaced: ({ reason }) => { replaced = reason !== 'repriced'; },
        });
        if (!signal.aborted) {
          link.href = 'https://etherscan.io/tx/' + receipt.transactionHash;
          const result = replaced ? 'Your wallet replaced the tip transaction.'
            : receipt.status === 'success' ? 'Tip confirmed. Thank you!' : 'The transaction reverted.';
          status.replaceChildren(result + ' ', link);
        }
      } catch {
        if (!signal.aborted) status.replaceChildren('Tip submitted. Check its confirmation on Etherscan. ', link);
      }
    } catch (error) {
      if (!signal.aborted) status.textContent = walletErrorMessage(error) ||
        'Check your wallet’s ETH balance and Ethereum mainnet connection before trying again.';
    } finally {
      registry.destroy();
      if (action?.signal === signal) {
        submit.disabled = copy.disabled = amount.readOnly = false;
        label.textContent = 'Review in wallet';
        action = null;
      }
    }
  });
}
