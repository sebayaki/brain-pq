// SPDX-License-Identifier: BUSL-1.1
import { formatUnits } from 'viem';
import { assetsForNetwork } from './balances.mjs';
import { NETWORK } from './network.mjs';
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
  check: '<path d="m5 12 4 4L19 6"/>',
  refresh: '<path d="M19 8a7.5 7.5 0 1 0 .2 7M19 4v4h-4"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  verified:
    '<path d="m12 2 7 3v6c0 4.5-3.4 8.1-7 10-3.6-1.9-7-5.5-7-10V5z"/><path d="m8.5 11.5 2.5 2.5 4.5-5"/>',
  watch:
    '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
  bookmarks: '<path d="M5 5.5h12v15L11 17l-6 3.5zM9 2h11v14"/>',
  file: '<path d="M6 2.5h8l4 4v15H6zM14 3v4h4M9 13h6m-6 4h4"/>',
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
const txLink = (hash) =>
  `<a class="pf-link" href="${NETWORK.blockExplorers.default.url}/tx/${escape(hash)}" target="_blank" rel="noreferrer">View transaction ${glyph('upRight', 14)}</a>`;

function holdingsName(asset) {
  const coin = assetsForNetwork().find(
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

function identity(s, hasFiles) {
  const owner = s.mode === 'owner';
  const inventory = !s.mismatch && (!owner || s.verified || s.rows);
  const title = s.mismatch
    ? 'Vault mismatch'
    : !s.address
      ? 'Your signing keys'
      : owner
        ? s.verified
          ? 'Your vault'
          : 'Open your vault'
        : s.verified
          ? 'Watched vault'
          : 'Watched address';
  const heading = `<header class="pf-heading ws-heading"><div><h1 tabindex="-1">${title}</h1></div>
    <div class="pf-tools">${!owner ? button('Watchlist', 'open-watch', { mark: 'bookmarks' }) : ''}${hasFiles ? button('Transfer files', 'open-files', { mark: 'file' }) : ''}${button(owner ? 'Lock & close' : 'Close', 'exit', { mark: owner ? 'lock' : 'close' })}</div></header>`;
  if (!s.address || s.mismatch)
    return (
      heading +
      `<p class="pf-intro">${
        s.mismatch
          ? 'These keys belong to a different vault. Check your passphrase and email salt.'
          : `Your keys are available on this device. Creating a vault on ${escape(NETWORK.name)} requires a build with a verified factory address.`
      }</p>`
    );
  const native = s.rows?.find((a) => a.kind === 0);
  const amount = native?.balance != null ? balance(native) : null;
  const info = s.checkingVerification
    ? 'Checking vault…'
    : s.verified
      ? owner
        ? 'Verified vault'
        : 'Verified vault · Watch only'
      : owner
        ? s.absent
          ? 'Ready to create'
          : 'Verification required'
        : 'Watch only';
  const primary =
    owner && !s.verified
      ? s.absent
        ? button('Create vault', 'create', { style: 'light', mark: 'add' })
        : s.connectionError || s.loading
          ? ''
          : button('Check vault', 'refresh', { style: 'light', mark: 'refresh' })
      : s.verified && !owner
        ? button('Unlock vault', 'unlock', { style: 'light', mark: 'key' })
        : '';
  const addressLabel =
    owner && !s.verified
      ? 'Predicted vault address'
      : s.verified
        ? 'Vault address'
        : 'Public address';
  const shelf = inventory
    ? `<div class="pf-native"><span>${(native?.stale || s.connectionError) && amount != null ? 'Last checked ETH balance' : 'ETH balance'}</span><p>${amount == null ? (s.loading ? '<i class="pf-loading-ledger" aria-label="Loading balance"></i>' : '<span class="pf-no-amount">Unavailable</span>') : `<strong title="${escape(amount)} ETH" aria-label="${escape(amount)} ETH">${escape(summaryAmount(amount))}</strong><small>ETH</small>`}</p></div>`
    : '';
  const hint = owner && !s.verified && !s.loading && !s.connectionError
    ? s.absent
      ? `<dl class="pf-creation-roles">
          <div><dt>Who can create it?</dt><dd>Anyone with an Ethereum wallet. Creating the vault grants no withdrawal rights.</dd></div>
          <div><dt>How do I recover it?</dt><dd>Your original passphrase and email salt (if used) restore both withdrawal keys.</dd></div>
        </dl>`
      : '<p class="pf-summary-note">Connect to the network to check whether this vault exists.</p>'
    : '';
  const copyLabel = s.copied ? 'Address copied' : 'Copy address';
  return `${heading}<section class="pf-account" aria-label="Account summary"><div class="pf-account-info"><span class="pf-mode">${glyph(s.verified ? 'verified' : owner ? 'key' : 'watch', 15)}${info}</span>
    <div class="pf-address"><span>${addressLabel}</span><div><code>${escape(s.address)}</code><button type="button" data-action="copy" class="pf-icon-button" data-copied="${!!s.copied}" aria-label="${copyLabel}" title="${copyLabel}">${glyph('copy', 16)}${glyph('check', 18)}</button></div></div>
    ${hint}${primary}${s.createHash ? txLink(s.createHash) : ''}</div>${shelf}</section>`;
}

function emptyPortfolio(s) {
  const title = s.discovery === 'complete' ? 'No holdings found' : 'No holdings found yet';
  const body =
    s.discovery !== 'complete'
      ? 'Tokens can also be added by contract address.'
      : s.verified
        ? `Receive ${NETWORK.name} ETH or tokens at the vault address above.`
        : `No assets were found for this address on ${NETWORK.name}.`;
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
  const rows = (s.rows || []).flatMap((asset, index) => {
    if (asset.balance === 0n) return [];
    const [name, mark, symbol] = holdingsName(asset);
    const stale = asset.stale || !!s.connectionError;
    const canSend =
      s.verified &&
      !s.checkingVerification &&
      !stale &&
      asset.balance > 0n &&
      !s.draft &&
      !s.request &&
      !s.signed;
    const detail =
      mark === 'eth' ? 'Native asset' : mark === 'token' ? short(asset.contract) : symbol;
    const units = asset.balance == null || asset.decimals == null || asset.kind >= 2 ? '' : symbol;
    return [
      `<tr><th scope="row"><div class="pf-asset"><span class="pf-coin pf-coin-${mark}">${glyph(mark, 21)}</span><div><strong>${escape(name)}</strong><small title="${escape(asset.contract)}">${escape(detail)}</small></div></div></th>
      <td class="pf-standard">${asset.kind === 0 ? 'Native' : kinds[asset.kind]}</td><td class="pf-quantity">${escape(balance(asset))}${units ? ` <small>${escape(units)}</small>` : ''}${stale && asset.balance != null ? '<span class="pf-stale">Last checked</span>' : ''}</td>
      ${s.verified ? `<td class="pf-row-action">${canSend ? button(s.mode === 'owner' ? 'Send' : 'Prepare', 'send', { mark: 'upRight', attributes: `data-row="${index}" aria-label="${s.mode === 'owner' ? 'Send' : 'Prepare transfer of'} ${escape(name)}"` }) : ''}</td>` : ''}</tr>`,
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
    body = `<div class="pf-skeleton-ledger" role="status"><span class="pf-sr">${s.loading ? 'Reading balances' : 'Discovering holdings'}</span>${ledger(skeletonRows(s.verified), s.verified)}</div>`;
  } else {
    body = rows.length ? ledger(rows.join(''), s.verified) : emptyPortfolio(s);
    if (status)
      body += `<div class="pf-discovery" role="status"><span>${escape(status)}</span>${retry ? button('Retry', 'retry') : ''}</div>`;
  }
  return `<section class="pf-holdings" aria-labelledby="holdings-title"><div class="pf-section-head"><h2 id="holdings-title">Holdings</h2>
    ${failed ? '' : `<div class="pf-tools">${button('Add token', 'open-asset', { mark: 'add' })}${retry || checking ? '' : button('Refresh', 'refresh', { mark: 'refresh' })}</div>`}</div>${body}</section>`;
}

function transfer(s) {
  const p = s.signed ?? s.request;
  if (!p && !s.draft) return '';
  let title, content, controls;
  if (p) {
    const w = p.withdrawal;
    title =
      s.receipt === 'reverted'
        ? 'Transfer reverted'
        : s.receipt === 'success'
          ? 'Transfer confirmed'
          : s.sendHash
            ? 'Transfer submitted'
            : s.signed
              ? 'Signed transfer'
              : 'Review transfer';
    const seconds = BigInt(w.deadline);
    const expires =
      seconds <= 8640000000000n ? new Date(Number(seconds) * 1000).toLocaleString() : w.deadline;
    content = `<p class="pf-send-amount">${escape(describeTransferAmount(w, p.chainId))}</p><dl class="pf-receipt">${item('Recipient', w.recipient)}${item('From vault', p.vault)}${item('Network', NETWORK.name)}
      ${w.kind !== 0 ? item('Token contract', w.token) : ''}${w.kind >= 2 ? item('Token ID', w.tokenId) : ''}${item('Expires', expires)}</dl>`;
    if (s.sendHash) {
      content += txLink(s.sendHash);
      controls =
        (s.receipt ? '' : button('Check confirmation', 'receipt', { style: 'solid' })) +
        button('Done', 'cancel-transfer');
    } else if (s.signed) {
      content +=
        '<p>Anyone with the signed file can submit this exact transfer before it expires.</p>';
      controls =
        (s.verified
          ? button('Submit with wallet', 'broadcast', { style: 'solid', mark: 'upRight' })
          : '') +
        button('Save signed file', 'export-signed', { mark: 'download' }) +
        button('Close', 'cancel-transfer');
    } else {
      if (s.mode === 'watch')
        content +=
          '<p>Take the unsigned request to your signing device, then bring the signed file back here.</p>';
      controls =
        (s.mode === 'owner'
          ? button('Sign transfer', 'sign', { style: 'solid', mark: 'key' })
          : '') +
        button('Save unsigned request', 'export-request', {
          style: s.mode === 'watch' ? 'solid' : 'quiet',
          mark: 'download',
        }) +
        button(s.draft ? 'Edit' : 'Close', s.draft ? 'edit' : 'cancel-transfer');
    }
  } else {
    const { asset, recipient, amount } = s.draft;
    const [name, , symbol] = holdingsName(asset);
    title = s.mode === 'owner' ? `Send ${name}` : `Prepare transfer of ${name}`;
    const label =
      asset.kind === 1 && asset.decimals == null
        ? 'Amount in base units'
        : asset.kind === 3
          ? 'Quantity'
          : 'Amount';
    content = `<form data-form="prepare">${field('Recipient address', 'recipient', recipient, inputAddress)}
      ${asset.kind === 2 ? '' : `<div class="pf-amount-field">
        ${field(label, 'amount', amount, 'inputmode="decimal" placeholder="0" autocomplete="off" maxlength="340"')}
        <button type="button" class="pf-max" data-action="max-amount" title="Use full available balance">Max</button>
      </div>`}
      <p>Available · ${escape(balance(asset))} ${escape(symbol)}</p><div class="pf-action-row">${submit('Review transfer')}${button('Cancel', 'cancel-transfer')}</div></form>`;
    controls = '';
  }
  return `<section class="ws-transfer pf-transfer" id="transfer-panel"><h2 tabindex="-1">${escape(title)}</h2>${content}${controls ? `<div class="pf-action-row">${controls}</div>` : ''}</section>`;
}

function portfolioDialog(s, canSign) {
  if (!s.dialog) return '';
  let title, body;
  if (s.dialog === 'asset') {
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
  } else if (s.dialog === 'watch') {
    title = 'Your watchlist';
    body = `<ul class="pf-watchlist">${s.watch
      .map(
        (w) =>
          `<li>${
            w.address === s.address
              ? `<span><strong>Current address</strong><code>${escape(w.address)}</code></span>`
              : `<button type="button" data-action="switch-watch" data-address="${escape(w.address)}"><code>${escape(w.address)}</code>${glyph('arrow')}</button>`
          }</li>`,
      )
      .join('')}</ul>${button('Remove current address', 'forget')}`;
  } else {
    title = 'Import a transfer';
    const fileForm = (type, label, note) =>
      `<form class="pf-file" data-form="${type}"><label class="pf-field"><span>${label}</span><input type="file" name="file" accept=".json,application/json" required></label><p>${note}</p>${submit('Review file')}</form>`;
    body =
      (canSign
        ? fileForm(
            'unsigned',
            'Unsigned request',
            'Review the transfer before signing it with your two keys.',
          )
        : '') +
      (s.verified
        ? fileForm(
            'signed',
            'Signed transfer',
            'Verify a signed file before submitting it to the network.',
          )
        : '');
  }
  return `<dialog data-dialog="${s.dialog}" class="portfolio-dialog" aria-labelledby="portfolio-dialog-title"><header><h2 id="portfolio-dialog-title">${title}</h2><button class="pf-close" aria-label="Close dialog" data-action="close-dialog" type="button">${glyph('close')}</button></header>
    ${body}<p class="pf-dialog-status" role="${s.dialogError ? 'alert' : 'status'}" ${s.dialogError || s.pending ? '' : 'hidden'}>${escape(s.dialogError || s.pending)}</p></dialog>`;
}
export function panelMarkup(s) {
  const inventory = !s.mismatch && (s.mode === 'watch' || s.verified || s.rows);
  const canSign = s.address && s.mode === 'owner' && !s.mismatch && !s.absent;
  const hasFiles = !s.draft && !s.request && !s.signed && (canSign || s.verified);
  const feedback = s.error || s.pending || s.message || (!inventory && s.connectionError);
  return `<div class="vault-workspace">${identity(s, hasFiles)}
    ${!s.dialog && feedback ? `<div class="pf-status" role="${s.error || s.connectionError ? 'alert' : 'status'}">${escape(feedback)}${s.connectionError && !inventory ? button('Retry', 'retry') : ''}</div>` : ''}
    ${transfer(s)}${inventory ? holdings(s) : ''}${fingerprints(s.mode === 'owner' ? s.keys : s.verified)}
    ${portfolioDialog(s, canSign)}</div>`;
}
