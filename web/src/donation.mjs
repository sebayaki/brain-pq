// SPDX-License-Identifier: MIT
import { toHex } from 'viem';
import { mainnet } from 'viem/chains';
import { baseUnits } from './transfer-request.mjs';
import { createWalletDiscovery, connectWallet, ensureWalletNetwork, walletErrorMessage } from './wallets.mjs';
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
  let action;
  address.textContent = RECIPIENT;

  find('copy-recipient').addEventListener('click', async () => {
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
    submit.disabled = true;
    status.textContent = '';
    try {
      const wallet = await chooseWallet(registry, {
        purpose: 'donate', signal,
        paymentLink: `https://link.metamask.io/send/${RECIPIENT}@1?value=${wei}`,
      });
      if (!wallet || signal.aborted) return;
      status.textContent = `Review your ${entered} ETH tip in ${wallet.name}.`;
      const hash = await requestDonation(wallet.provider, wei, signal);
      if (!signal.aborted) {
        form.reset();
        status.textContent = 'Thank you! Your tip was submitted.';
        if (/^0x[0-9a-f]{64}$/i.test(hash)) {
          const link = document.createElement('a');
          link.href = 'https://etherscan.io/tx/' + hash;
          link.textContent = 'View transaction';
          link.target = '_blank';
          link.rel = 'noreferrer';
          status.append(' ', link);
        }
      }
    } catch (error) {
      if (!signal.aborted) status.textContent = walletErrorMessage(error) ||
        'Check your wallet’s ETH balance and Ethereum mainnet connection before trying again.';
    } finally {
      registry.destroy();
      amount.readOnly = false;
      submit.disabled = false;
      action = null;
    }
  });
}
