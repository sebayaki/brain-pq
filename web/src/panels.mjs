// SPDX-License-Identifier: MIT
import { formatUnits } from 'viem';
import { assetsForNetwork } from './balances.mjs';
import { DEFAULT_NETWORK, networkFor } from './network.mjs';
import { networkPicker, networkTag } from './network-picker.mjs';
import { describeTransferAmount } from './transfer-request.mjs';
import { icon } from './icons.mjs';

const kinds = ['ETH', 'ERC-20', 'ERC-721', 'ERC-1155'];
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const short = (address) => address.slice(0, 7) + '…' + address.slice(-5);
const inputAddress =
  'minlength="42" maxlength="42" placeholder="0x…" autocapitalize="none" autocomplete="off" spellcheck="false"';
const integer = 'inputmode="numeric" pattern="[0-9]+"';
const localGlyphs = {
  wallet: '<path d="M19 7V4l-13 2a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h14V8H6a2 2 0 0 1 0-4"/><path d="M20 12h-5v4h5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  refresh: '<path d="M19 8a7.5 7.5 0 1 0 .2 7M19 4v4h-4"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  verified:
    '<path d="m12 2 7 3v6c0 4.5-3.4 8.1-7 10-3.6-1.9-7-5.5-7-10V5z"/><path d="m8.5 11.5 2.5 2.5 4.5-5"/>',
  watch:
    '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
  bookmarks: '<path d="M5 5.5h12v15L11 17l-6 3.5zM9 2h11v14"/>',
  hashTree:
    '<path d="M3 4l4.5 7L12 4l4.5 7L21 4m-13.5 7 4.5 7 4.5-7"/><circle cx="12" cy="18" r="2"/>',
  lattice:
    '<path d="m12 2 10 10-10 10L2 12zM7 7l10 10M17 7 7 17"/><circle cx="12" cy="12" r="1.6"/>',
  back: '<path d="m11 6-6 6 6 6m-5-6h14"/>',
};
function glyph(name, size = 17) {
  return localGlyphs[name]
    ? `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${localGlyphs[name]}</svg>`
    : icon(name, size);
}
function button(label, action, { style = 'quiet', mark = '', attributes = '' } = {}) {
  return `<button class="pf-button pf-${style}" type="button" data-action="${action}" ${attributes}>${mark ? glyph(mark) : ''}<span>${escape(label)}</span></button>`;
}
const submit = (label) =>
  `<button class="pf-button pf-solid" type="submit">${escape(label)}${glyph('arrow')}</button>`;
const field = (label, name, value, attrs) =>
  `<label class="pf-field"><span>${escape(label)}</span><input name="${name}" value="${escape(value)}" ${attrs} required></label>`;
const item = (label, value) => `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`;
const txLink = (hash, network) =>
  `<a class="pf-link" href="${network.blockExplorers.default.url}/tx/${escape(hash)}" target="_blank" rel="noreferrer">View transaction ${glyph('upRight', 14)}</a>`;

function holdingsName(asset, network) {
  if (asset.kind === 0) return [network.nativeCurrency.name, network.nativeCurrency.symbol === 'ETH' ? 'eth' : 'token', network.nativeCurrency.symbol];
  const coin = assetsForNetwork(network.id).find(
    (a) => asset.kind < 2 && a.contract === (asset.contract?.toLowerCase() ?? null),
  );
  const names = {
    ETH: ['Ether', 'eth'],
    USDC: ['USD Coin', 'dollar'],
    USDT: ['Tether USD', 'tether'],
    DAI: ['Dai', 'dai'],
  };
  if (coin && names[coin.symbol]) return [...names[coin.symbol], coin.symbol];
  const symbol = asset.symbol || kinds[asset.kind];
  return [symbol + (asset.kind >= 2 ? ' #' + asset.tokenId : ''), 'token', symbol];
}
function balance(asset) {
  if (asset.balance == null) return 'Unavailable';
  return asset.decimals == null
    ? `${asset.balance} base units`
    : formatUnits(asset.balance, asset.decimals);
}

// Keep the ledger exact. The summary uses four decimal places and never rounds a positive amount to zero.
function summaryAmount(amount) {
  const [whole, fraction = ''] = amount.split('.');
  if (whole === '0' && fraction.length > 4 && fraction.startsWith('0000')) return '<0.0001';
  if (whole.length > 9) return '≈' + whole[0] + '.' + whole.slice(1, 4) + 'e+' + (whole.length - 1);
  const formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
  return (fraction.length > 4 ? '≈' : '') + formatter.format(amount);
}

function fingerprints(keys) {
  if (!keys) return '';
  const print = (
    name,
    family,
    hash,
    mark,
  ) => `<div class="fingerprint"><dt>${glyph(mark, 24)}<span><strong>${name}</strong><small>${family}</small></span></dt>
    <dd><code>${escape(hash.slice(0, 34))}<wbr>${escape(hash.slice(34))}</code></dd></div>`;
  return `<section class="pf-signers" aria-labelledby="fingerprint-title"><div><h2 id="fingerprint-title">Public key fingerprints</h2>
    <p>Both post-quantum keys must sign each withdrawal.</p></div>
    <dl>${print('SLH-DSA', 'Hash-based', keys.slhKeyHash, 'hashTree')}${print('ML-DSA', 'Lattice-based', keys.mlKeyHash, 'lattice')}</dl></section>`;
}

function workspaceHeading(title, controls) {
  return `<header class="pf-heading ws-heading"><h1 tabindex="-1">${escape(title)}</h1><div class="pf-tools">${controls}</div></header>`;
}

function watchLookup(s) {
  let title = 'Checking vault…';
  let detail = `Looking for a BrainPQ vault on ${s.network.name}.`;
  let controls = '';
  if (!s.checkingVerification && s.watchInvalid) {
    title = s.scanning ? 'Searching networks…' : s.foundChains?.length ? 'Choose a deployed vault' : s.scanErrors ? 'Vault search incomplete' : 'Vault not found';
    detail = s.scanning ? `No vault on ${s.network.name}. Checking the other networks for this address.`
      : s.foundChains?.length ? `No vault on ${s.network.name}. Select a network above to see its holdings.`
      : s.scanErrors ? 'No vault was found on the networks that responded. Retry the search or check the address.'
      : 'No deployed BrainPQ vault was found at this address. Check the address or create a new vault.';
    if (!s.scanning) controls = button('Edit address', 'edit-watch', { style: 'solid' }) +
      button('Create a vault', 'new-vault', { mark: 'add' });
  } else if (!s.checkingVerification && s.connectionError) {
    title = 'Unable to check vault';
    detail = s.connectionError;
    controls = button('Try again', 'retry', { style: 'solid', mark: 'refresh' }) +
      button('Edit address', 'edit-watch');
  }

  return `<div class="vault-workspace pf-lookup">
    ${workspaceHeading(title, networkPicker(s.network, s.foundChains, !!s.switching) + button('Close', 'exit', { mark: 'close' }))}
    ${foundNetworks(s)}<div class="pf-lookup-result"><code>${escape(s.address)}</code>
      <p role="status">${escape(detail)}</p>
      ${controls ? `<div class="pf-action-row">${controls}</div>` : ''}
    </div></div>`;
}

function identity(s, locating) {
  const owner = s.mode === 'owner';
  const readyToCreate = owner && s.absent && !locating && !s.verified && !s.loading && !s.connectionError;
  const title = s.mismatch
    ? 'These keys belong to a different vault'
    : !s.address
      ? 'Your signing keys'
      : !owner
        ? 'Watched vault'
        : s.verified
          ? 'Your vault'
          : readyToCreate
            ? 'Create your vault'
            : 'Find your vault';
  const chooser = locating ? '' : networkPicker(s.network, s.foundChains, !!(s.pending || s.switching));
  const heading = workspaceHeading(
    title,
    (readyToCreate ? '' : chooser) + (!owner ? button('Watchlist', 'open-watch', { mark: 'bookmarks' }) : '') +
      button(owner ? 'Lock & close' : 'Close', 'exit', { mark: owner ? 'lock' : 'close' }),
  );
  if (s.mismatch)
    return heading + `<p class="pf-intro">Enter the original passphrase and email salt you used for the vault you chose.</p>
      ${button('Try again', 'retry-unlock', { style: 'solid', mark: 'key' })}`;
  if (!s.address) return heading;
  if (locating) {
    const status = s.checkingVerification ? `Checking for your vault on ${s.network.name}…` : 'Checking for your vault on other networks…';
    return heading + `<section class="pf-account" aria-label="Vault lookup"><div class="pf-mode" role="status"><span class="pf-spinner" aria-hidden="true"></span>${escape(status)}</div></section>`;
  }
  const native = s.rows?.find((a) => a.kind === 0);
  const amount = native?.balance != null ? balance(native) : null;
  const info = s.verified
    ? (owner ? 'Verified vault' : 'Verified vault · Watch only')
    : (readyToCreate ? 'Ready to create' : 'Verification required');
  const primary = s.walletOperation === 'create' ? walletStatus(s.pending) :
    owner && !s.verified
      ? readyToCreate
        ? button('Create vault', 'create', { style: 'light', mark: 'arrow' })
        : s.connectionError || s.loading
          ? ''
          : button('Check vault', 'refresh', { style: 'light', mark: 'refresh' })
      : s.verified && !owner
        ? button('Unlock to send', 'unlock', { style: 'light', mark: 'key' })
        : '';
  const addressLabel = s.verified ? 'Vault address' : 'Predicted vault address';
  const shelf = s.verified
    ? `<div class="pf-native"><span>${(native?.stale || s.connectionError) && amount != null ? 'Last checked ' : ''}${s.network.nativeCurrency.symbol} balance</span><p>${amount == null ? (s.loading ? '<i class="pf-loading-ledger" aria-label="Loading balance"></i>' : '<span class="pf-no-amount">Unavailable</span>') : `<strong title="${escape(amount)} ${s.network.nativeCurrency.symbol}" aria-label="${escape(amount)} ${s.network.nativeCurrency.symbol}">${escape(summaryAmount(amount))}</strong><small>${s.network.nativeCurrency.symbol}</small>`}</p></div>`
    : '';
  const copyLabel = s.copied ? 'Address copied' : 'Copy address';
  const address = s.verified || s.absent ? `<div class="pf-address">
    <span>${addressLabel}</span>
    <div><code>${escape(s.address)}</code><button type="button" data-action="copy" class="pf-icon-button" data-copied="${!!s.copied}" aria-label="${copyLabel}" aria-describedby="vault-address-risk" title="${copyLabel}">${glyph('copy', 16)}${glyph('check', 16)}</button></div>
    <p class="pf-address-notice" id="vault-address-risk"><strong>Unaudited research preview.</strong> Use it at your own risk. <a href="https://github.com/sebayaki/brain-pq" target="_blank" rel="noreferrer">Review codebase</a></p>
    ${s.absent ? '<p class="pf-address-notice">Wait for vault creation to be confirmed here before depositing.</p>' : ''}
  </div>` : '';
  const creationLink = s.createHash ? txLink(s.createHash, s.network) : '';
  if (readyToCreate) {
    return `${heading}<section class="pf-creation" aria-label="Vault creation">
      <div class="pf-creation-main">
        <span class="pf-creation-status">${s.walletOperation === 'create' ? 'Vault creation' : info}</span>
        ${address}<div class="pf-chain-actions">${chooser}${primary}</div>${creationLink}
      </div>
      <dl class="pf-creation-roles">
        <div><dt>${glyph('wallet', 21)}Who can create it?</dt><dd>Any wallet on ${escape(s.network.name)} can pay the network gas. Only your two keys can authorize withdrawals.</dd></div>
        <div><dt>${glyph('key', 21)}How do I recover it?</dt><dd>Use your original passphrase and the same email salt, if you added one, to restore both keys.</dd></div>
      </dl>
    </section>`;
  }
  const hint = owner && !s.verified && !s.loading && !s.connectionError
    ? '<p class="pf-summary-note">Connect to the network to check whether this vault exists.</p>'
    : '';
  return `${heading}<section class="pf-account" aria-label="Vault summary"><div class="pf-account-info"><span class="pf-mode">${glyph(s.verified ? 'verified' : owner ? 'key' : 'watch', 15)}${info}</span>
    ${address}${hint}${primary}${creationLink}</div>${shelf}</section>`;
}

function emptyPortfolio(s) {
  const title = s.discovery === 'complete' ? 'No holdings found' : 'No holdings found yet';
  const body =
    s.discovery !== 'complete'
      ? 'Tokens can also be added by contract address.'
      : s.verified
        ? `Receive ${s.network.name} ${s.network.nativeCurrency.symbol} or tokens at the vault address above.`
        : `No assets were found for this address on ${s.network.name}.`;
  return `<div class="pf-empty"><svg aria-hidden="true" width="74" height="57" viewBox="0 0 74 57" fill="none" stroke="currentColor" stroke-linejoin="round">
   <path d="m7 37 28 13 31-14-29-13z" fill="var(--pf-tint)"/><path d="m7 31 28 13 31-14-29-13z" fill="var(--pf-surface)"/>
   <path d="m7 25 28 13 31-14-29-13z" fill="var(--pf-tint)"/><path d="m37 4 7 10-7 5-7-5z" fill="var(--pf-surface)"/><path d="m30 16 7 6 7-6-7 11z" fill="var(--pf-surface)"/></svg>
   <div><strong>${title}</strong><p>${escape(body)}</p></div></div>`;
}
function ledger(rows, canSend) {
  return `<table class="pf-ledger"><thead><tr><th scope="col">Asset</th><th scope="col" class="pf-standard">Standard</th><th scope="col" class="pf-quantity">Balance</th>${canSend ? '<th scope="col"><span class="pf-sr">Transfer</span></th>' : ''}</tr></thead><tbody>${rows}</tbody></table>`;
}

function skeletonRows(canSend) {
  return Array.from(
    { length: 3 },
    () =>
      `<tr class="pf-skeleton" aria-hidden="true"><td><div class="pf-asset"><i class="pf-sk-coin"></i><div><i class="pf-sk-name"></i><i class="pf-sk-meta"></i></div></div></td><td class="pf-standard"><i class="pf-sk-kind"></i></td><td class="pf-quantity"><i class="pf-sk-balance"></i></td>${canSend ? '<td></td>' : ''}</tr>`,
  ).join('');
}
function holdings(s) {
  const showTransferColumn = s.mode === 'owner' && s.verified;
  const rows = (s.rows || []).flatMap((asset, index) => {
    if (asset.balance === 0n) return [];
    const [name, mark, symbol] = holdingsName(asset, s.network);
    const stale = asset.stale || !!s.connectionError;
    const canSend =
      !s.checkingVerification &&
      !stale &&
      asset.balance > 0n &&
      !s.draft &&
      !s.request &&
      !s.signed;
    const detail =
      asset.kind === 0 ? 'Native asset' : mark === 'token' ? short(asset.contract) : symbol;
    const units = asset.balance == null || asset.decimals == null || asset.kind >= 2 ? '' : symbol;
    return [
      `<tr><th scope="row"><div class="pf-asset"><span class="pf-coin pf-coin-${mark}">${glyph(mark, 21)}</span><div><strong>${escape(name)}</strong><small title="${escape(asset.contract)}">${escape(detail)}</small></div></div></th>
      <td class="pf-standard">${asset.kind === 0 ? 'Native' : kinds[asset.kind]}</td><td class="pf-quantity">${escape(balance(asset))}${units ? ` <small>${escape(units)}</small>` : ''}${stale && asset.balance != null ? '<span class="pf-stale">Last checked</span>' : ''}</td>
      ${showTransferColumn ? `<td class="pf-row-action">${canSend ? button('Send', 'send', { mark: 'upRight', attributes: `data-row="${index}" aria-label="Send ${escape(name)}"` }) : ''}</td>` : ''}</tr>`,
    ];
  });
  const checking = s.loading || s.discovery === 'searching';
  const failed = !s.rows && !!s.connectionError;
  const missing = s.rows?.some((a) => a.balance == null);
  const retry = !!s.connectionError || s.discovery === 'partial' || s.balanceWarning || missing;
  const status = s.connectionError
    ? 'Showing the last available balances. ' + s.connectionError
    : s.balanceWarning
      ? s.balanceWarning
      : s.discovery === 'searching'
        ? 'Checking incoming token transfers…'
        : s.discovery === 'partial'
          ? 'Some tokens may still be missing.'
          : missing
            ? 'Some balances could not be read.'
            : '';
  const working = checking && !rows.length;
  let body;
  if (failed) {
    body = `<div class="pf-error" role="alert"><div><strong>Unable to load holdings</strong><p>${escape(s.connectionError)}</p></div>${button('Retry', 'retry', { mark: 'refresh' })}</div>`;
  } else if (working) {
    body = `<div class="pf-skeleton-ledger" role="status"><span class="pf-sr">${s.loading ? 'Reading balances' : 'Discovering holdings'}</span>${ledger(skeletonRows(showTransferColumn), showTransferColumn)}</div>`;
  } else {
    body = rows.length ? ledger(rows.join(''), showTransferColumn) : emptyPortfolio(s);
    if (status)
      body += `<div class="pf-discovery" role="status"><span>${escape(status)}</span>${retry ? button('Retry', 'retry') : ''}</div>`;
  }
  return `<section class="pf-holdings" aria-labelledby="holdings-title"><div class="pf-section-head"><div class="pf-holdings-title"><h2 id="holdings-title">Holdings</h2><span class="chain-tag">${networkTag(s.network)}</span></div>
    ${failed ? '' : `<div class="pf-tools">${button('Add token', 'open-asset', { mark: 'add' })}${retry || checking ? '' : button('Refresh', 'refresh', { mark: 'refresh' })}</div>`}</div>
    <p class="pf-deposit-warning" role="note"><strong>Check before depositing.</strong> This vault cannot withdraw NFTs that require custom transfers (like original CryptoPunks) or tokens that return <code>false</code> even on successful transfers.</p>
    ${body}</section>`;
}

function busyButton(label) {
  return `<button type="button" class="pf-button pf-solid pf-busy-button" disabled><span class="pf-spinner" aria-hidden="true"></span>${escape(label)}</button>`;
}

function walletStatus(message) {
  return `<div class="pf-wallet-status" role="status"><span class="pf-spinner" aria-hidden="true"></span><span>${escape(message)}</span></div>`;
}

function signingProgress(step) {
  const signingML = step === 'ml';
  const signer = (name, mark, status) => `<span class="pf-key-step" data-state="${status}">
    <span class="pf-key-mark">${glyph(status === 'Signed' ? 'check' : mark)}</span>
    <span><strong>${name}</strong><small>${status}</small></span></span>`;
  return `<div class="pf-signing-progress" role="status" aria-atomic="true">
    <span class="pf-signer-pair">${signer('SLH-DSA', 'hashTree', signingML ? 'Signed' : step === 'slh' ? 'Signing' : 'Waiting')}${signer('ML-DSA', 'lattice', signingML ? 'Signing' : 'Waiting')}</span>
    <p>Using the two post-quantum keys derived from your passphrase.</p></div>`;
}

function transfer(s) {
  const p = s.signed ?? s.request;
  if (s.mode !== 'owner' || (!s.verified && !s.sendHash) || (!p && !s.draft)) return '';
  let title, content, controls;
  if (p) {
    const w = p.withdrawal;
    title =
      s.receipt === 'reverted'
        ? 'Transfer failed'
        : s.receipt === 'success'
          ? 'Transfer confirmed'
          : s.sendHash
            ? 'Transfer submitted'
            : s.signed
              ? 'Ready to submit'
              : 'Review transfer';
    const seconds = BigInt(w.deadline);
    const expires =
      seconds <= 8640000000000n ? new Date(Number(seconds) * 1000).toLocaleString() : w.deadline;
    content = `<p class="pf-send-amount">${escape(describeTransferAmount(w, p.chainId, s.draft?.asset))}</p><dl class="pf-receipt">${item('Recipient', w.recipient)}${item('From vault', p.vault)}${item('Network', networkFor(p.chainId).name)}
      ${w.kind !== 0 ? item(kinds[w.kind] + ' contract', w.token) : ''}${w.kind >= 2 ? item('Token ID', w.tokenId) : ''}${item('Expires', expires)}</dl>`;
    if (s.sendHash) content += txLink(s.sendHash, s.network);
    if (s.walletOperation === 'withdraw') {
      controls = walletStatus(s.pending);
    } else if (s.sendHash) {
      controls =
        (s.receipt ? '' : button('Check confirmation', 'receipt', { style: 'solid' })) +
        button('Done', 'cancel-transfer');
    } else if (s.signed) {
      content += `<div class="pf-signed-note">${glyph('check', 18)}<div>
        <strong>Both post-quantum keys derived from your passphrase have signed this transfer.</strong>
        <p>Any wallet on ${escape(s.network.name)} can submit it and pay the network fee.</p></div></div>`;
      controls =
        (s.verified
          ? button('Submit with wallet', 'broadcast', { style: 'solid', mark: 'upRight' })
          : '') +
        button('Discard transfer', 'cancel-transfer');
    } else if (s.transferStep) {
      controls = busyButton('Signing locally…') + signingProgress(s.transferStep);
    } else {
      controls =
        button('Sign transfer', 'sign', { style: 'solid', mark: 'key' }) +
        button('Edit transfer', 'edit');
    }
  } else {
    const { asset, recipient, amount } = s.draft;
    const [name, , symbol] = holdingsName(asset, s.network);
    title = `Send ${name}`;
    const label =
      asset.kind === 1 && asset.decimals == null
        ? 'Amount in base units'
        : asset.kind === 3
          ? 'Quantity'
          : 'Amount';
    const review = s.transferStep === 'prepare'
      ? `<span role="status">${busyButton('Preparing review…')}</span>`
      : submit('Review transfer');
    content = `<form data-form="prepare">${field('Recipient address', 'recipient', recipient, inputAddress)}
      ${asset.kind === 2 ? '' : `<div class="pf-amount-field">
        ${field(label, 'amount', amount, 'inputmode="decimal" placeholder="0" autocomplete="off" maxlength="340"')}
        <button type="button" class="pf-max" data-action="max-amount" title="Use full available balance">Max</button>
      </div>`}
      <p>Available · ${escape(balance(asset))} ${escape(symbol)}</p><div class="pf-action-row">${review}${button('Cancel', 'cancel-transfer')}</div></form>`;
    controls = '';
  }
  return `<section class="ws-transfer pf-transfer" id="transfer-panel"><h2 tabindex="-1">${escape(title)}</h2>${content}${controls ? `<div class="pf-action-row">${controls}</div>` : ''}</section>`;
}

function portfolioDialog(s) {
  if (!s.dialog) return '';
  let title, body;
  if (s.dialog === 'recovery') {
    title = 'Confirm vault recovery';
    const inputAttrs = 'autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false"';
    body = `<p>${s.pending ? 'Re-deriving your keys to verify this vault address.' : 'Re-enter your original inputs to check that they recover this vault.'}</p>
      <code class="pf-confirm-address">${escape(s.address)}</code>`;
    if (s.pending) {
      body += '<key-derivation-progress></key-derivation-progress>';
    } else {
      body += `<form data-form="recovery" autocomplete="off">
        <label class="pf-field"><span>Passphrase</span><input name="recovery-passphrase" type="password" ${inputAttrs} required autofocus></label>
        <label class="pf-field"><span>Email salt <small>Optional</small></span><input name="recovery-email" type="text" inputmode="email" ${inputAttrs} aria-describedby="recovery-salt-hint"></label>
        <p id="recovery-salt-hint">Leave blank if you originally left it blank.</p>
        <div class="pf-recovery-roles"><p><strong>Anyone with these inputs can withdraw.</strong></p>
          <p>Creating the vault publishes your ML-DSA public key onchain. The wallet you connect pays only network gas.</p></div>
        <label class="pf-loss-ack"><input type="checkbox" name="loss-ack" required>
          <span>I understand that if I lose my passphrase or the email salt I used, I cannot recover my vault or its funds.</span></label>
        <div class="pf-action-row">${submit('Verify and choose wallet')}${s.dialogError ? button('Start over', 'start-over') : ''}</div></form>`;
    }
  } else if (s.dialog === 'asset') {
    title = 'Add a token';
    const a = s.asset;
    body = `<form data-form="asset"><fieldset class="pf-segment"><legend>Token standard</legend><div>${kinds
      .slice(1)
      .map(
        (name, i) =>
          `<label><input type="radio" name="asset-kind" value="${i + 1}" ${a.kind === i + 1 ? 'checked' : ''}><span>${name}</span></label>`,
      )
      .join('')}</div></fieldset>
      ${field('Contract address', 'asset-contract', a.contract, inputAddress)}${a.kind >= 2 ? field('Token ID', 'asset-id', a.id, integer) : ''}<div class="pf-action-row">${submit('Add token')}</div></form>`;
  } else {
    title = 'Saved vaults';
    body = `<ul class="pf-watchlist">${s.watch
      .map(
        (w) =>
          `<li>${
            w.address === s.address
              ? `<span><strong>Current vault</strong><code>${escape(w.address)}</code></span>`
              : `<button type="button" data-action="switch-watch" data-address="${escape(w.address)}"><code>${escape(w.address)}</code>${glyph('arrow')}</button>`
          }</li>`,
      )
      .join('')}</ul>${button('Remove from watchlist', 'forget')}`;
  }
  return `<dialog data-dialog="${s.dialog}" class="portfolio-dialog" aria-labelledby="portfolio-dialog-title"><header><h2 id="portfolio-dialog-title">${title}</h2><button class="pf-close" aria-label="Close dialog" data-action="close-dialog" type="button">${glyph('close')}</button></header>
    ${body}<p class="pf-dialog-status" role="${s.dialogError ? 'alert' : 'status'}" ${s.dialogError || (s.pending && s.dialog !== 'recovery') ? '' : 'hidden'}>${escape(s.dialogError || s.pending)}</p></dialog>`;
}
function foundNetworks(s, locating = false) {
  const incomplete = s.scanErrors && !s.scanning;
  const status = s.scanning && !locating ? 'Checking other networks…' : incomplete ? 'Some networks could not be checked.' : '';
  if (!status && !s.foundChains?.length) return '';
  const buttons = (s.foundChains ?? []).map(id => {
    const n = networkFor(id);
    return `<button type="button" class="chain-found" data-chain-id="${id}" aria-pressed="${id === s.network.id}" ${s.pending || s.switching ? 'disabled' : ''}>${networkTag(n)}</button>`;
  }).join('');
  return `<div class="pf-found-list">${buttons ? '<span>Vault found on</span>' + buttons : ''}
    ${status ? `<span role="status">${status}</span>` : ''}
    ${incomplete ? button('Retry search', 'scan') : ''}</div>`;
}
export function panelMarkup(input) {
  const s = { network: DEFAULT_NETWORK, ...input };
  if (s.mode === 'watch' && !s.verified) return watchLookup(s);
  const inventory = !s.mismatch && s.verified;
  // While discovery is running, the first match can still open a vault on a different chain.
  const locating = !inventory && !s.mismatch && (s.checkingVerification ||
    (s.scanning && !s.userSelected && !s.dialog && !s.pending));
  const feedback = s.error || (!s.transferStep && !s.walletOperation && s.pending) || s.message || (!inventory && !locating && s.connectionError);
  return `<div class="vault-workspace">${identity(s, locating)}${foundNetworks(s, locating)}
    ${!s.dialog && feedback ? `<div class="pf-status" role="${s.error || s.connectionError ? 'alert' : 'status'}">${escape(feedback)}${s.connectionError && !inventory ? button('Retry', 'retry') : ''}</div>` : ''}
    ${transfer(s)}${inventory ? holdings(s) : ''}${fingerprints(s.mode === 'owner' ? s.keys : s.verified)}
    ${portfolioDialog(s)}</div>`;
}
