// SPDX-License-Identifier: BUSL-1.1
import { formatUnits } from 'viem';
import { assetsForNetwork } from './balances.mjs';
import { NETWORK } from './network.mjs';
import { describeTransferAmount } from './transfer-request.mjs';
import { icon } from './icons.mjs';

const kinds = ['ETH', 'ERC-20', 'ERC-721', 'ERC-1155'];
const e = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const short = (address) => `${address.slice(0, 8)}…${address.slice(-6)}`;
const action = (label, name, primary = false) =>
  `<button type="button" class="ws-${primary ? 'primary' : 'secondary'}" data-action="${name}">${label}</button>`;
const submit = (label) => `<button class="ws-primary" type="submit">${label}</button>`;
const note = (text) => `<p class="ws-note">${text}</p>`;
const field = (label, name, value, attrs) =>
  `<label class="ws-field"><span>${e(label)}</span><input name="${name}" value="${e(value)}" ${attrs} required></label>`;
const addressAttrs =
  'maxlength="42" minlength="42" placeholder="0x…" spellcheck="false" autocomplete="off" autocapitalize="off"';
const integerAttrs = 'inputmode="numeric" pattern="[0-9]+"';
const row = (label, value) => `<div><dt>${label}</dt><dd class="ws-mono">${e(value)}</dd></div>`;
const more = (id, title, content, state) =>
  `<details class="ws-details" data-section="${id}"${state.openSections.has(id) ? ' open' : ''}><summary>${title}</summary>${content}</details>`;
const fileForm = (type, label) =>
  `<form data-form="${type}"><label class="ws-field"><span>${label}</span><input type="file" name="file" accept=".json,application/json" required></label>
  <div class="ws-actions">${submit('Review file')}</div></form>`;
const txLink = (hash) =>
  `<a href="${NETWORK.blockExplorers.default.url}/tx/${e(hash)}" target="_blank" rel="noreferrer">View transaction ↗</a>`;

function keyDetails(keys) {
  if (!keys) return '';
  const fingerprint = (name, family, hash, mark) =>
    `<div class="fingerprint"><dt><svg viewBox="0 0 32 32" aria-hidden="true">${mark}</svg><span><strong>${name}</strong><small>${family}</small></span></dt>
      <dd><code>${e(hash.slice(0, 2))}<span>${e(hash.slice(2, 34))}</span><wbr><span>${e(hash.slice(34))}</span></code></dd></div>`;
  const hashTree =
    '<path d="M4 6l6 9 6-9m0 0 6 9 6-9M10 15l6 9 6-9"/><circle cx="16" cy="24" r="2.5"/>';
  const lattice =
    '<path d="M16 4 28 16 16 28 4 16ZM10 10l12 12M22 10 10 22"/><circle cx="16" cy="16" r="2.5"/>';
  return `<section class="signers" aria-labelledby="fingerprint-title"><h2 id="fingerprint-title">Public key fingerprints</h2>
    <p>These identify the two post-quantum keys that must sign each withdrawal.</p>
    <dl>${fingerprint('SLH-DSA', 'Hash-based', keys.slhKeyHash, hashTree)}${fingerprint('ML-DSA', 'Lattice-based', keys.mlKeyHash, lattice)}</dl></section>`;
}

function identityPanel(s) {
  const owner = s.mode === 'owner';
  const title = s.verified
    ? owner
      ? 'Your vault'
      : 'Watched vault'
    : owner
      ? 'Your signing keys'
      : 'Watched address';
  const heading = `<header class="ws-heading"><div><div class="network">${icon('eth', 15)} ${e(NETWORK.name)}${NETWORK.testnet ? ' testnet' : ''}</div><h1 tabindex="-1">${title}</h1></div>${action(owner ? 'Lock &amp; close' : 'Close', 'exit')}</header>`;
  if (!s.address || s.mismatch) {
    const body = s.mismatch
      ? 'These keys belong to a different vault. Close this session and check your passphrase and email salt.'
      : `Both keys are available on this device. Creating a vault on ${NETWORK.name} requires a build with its verified factory address.`;
    return `${heading}${note(e(body))}`;
  }
  let detail = '',
    controls = '';
  if (s.verified) {
    detail = owner
      ? 'Both post-quantum signing keys match this vault.'
      : 'Verified BrainPQ vault · Watch only';
    if (!owner) controls = action('Unlock vault', 'unlock');
  } else if (owner && s.absent) {
    detail = `Create your vault at this address before depositing. The one-time fee is 0.01 ${NETWORK.testnet ? NETWORK.name + ' ' : ''}ETH plus network gas.`;
    controls = action('Create vault · 0.01 ETH', 'create', true);
  } else if (owner) {
    detail = `This address is derived from your keys. Check ${NETWORK.name} to see whether your vault has been created.`;
    controls = action('Check vault', 'refresh', true);
  } else {
    detail = `Read-only balances on ${NETWORK.name}.`;
  }
  const address = `<div class="ws-address"><code>${e(s.address)}</code>${s.verified ? action(`${icon('copy', 16)} Copy address`, 'copy') : ''}</div>`;
  return `${heading}<section class="ws-panel"><h2>${owner && !s.verified ? 'Predicted address' : 'Ethereum address'}</h2>
    ${address}${note(detail)}${controls ? `<div class="ws-actions">${controls}</div>` : ''}
    ${s.createHash ? note(txLink(s.createHash)) : ''}</section>`;
}

function assetLabel(asset) {
  return (asset.symbol || kinds[asset.kind]) + (asset.kind >= 2 ? ` #${asset.tokenId}` : '');
}
const currency = {
  ETH: ['Ether', 'eth'],
  USDC: ['USD Coin', 'dollar'],
  USDT: ['Tether USD', 'tether'],
  DAI: ['Dai', 'dai'],
};
function currencyFor(asset) {
  const match = assetsForNetwork().find(
    ({ contract }) => asset.kind <= 1 && contract === (asset.contract?.toLowerCase() ?? null),
  );
  return match && currency[match.symbol];
}
function balance(asset) {
  if (asset.balance == null) return 'Unavailable';
  return asset.decimals == null
    ? `${asset.balance} base units`
    : formatUnits(asset.balance, asset.decimals);
}

function assetsPanel(s) {
  const visible = (s.rows ?? []).flatMap((asset, index) => {
    if (asset.balance === 0n) return [];
    const send = s.verified && asset.balance > 0n && !s.draft && !s.request && !s.signed;
    const coin = currencyFor(asset);
    const name = coin ? coin[0] : assetLabel(asset);
    const subtitle = coin ? asset.symbol : short(asset.contract);
    return [
      `<li><div class="ws-asset-name"><span class="asset-mark" aria-hidden="true">${icon(coin ? coin[1] : 'token', 20)}</span><div><strong>${e(name)}</strong><small title="${e(asset.contract || '')}">${e(subtitle)}</small></div></div>
      <span class="ws-mono">${e(balance(asset))}</span>${send ? `<button type="button" class="ws-secondary" data-action="send" data-row="${index}">${s.mode === 'owner' ? 'Send' : 'Prepare transfer'}</button>` : ''}</li>`,
    ];
  });
  const summary = visible.length
    ? `<ul class="ws-assets">${visible.join('')}</ul>`
    : note(
        s.rows
          ? 'No balances found among the assets checked.'
          : s.pending
            ? 'Reading balances…'
            : 'Refresh to load balances.',
      );
  const a = s.asset;
  const assetForm = `<form data-form="asset"><label class="ws-field"><span>Token standard</span><select name="asset-kind">${kinds
    .slice(1)
    .map(
      (kind, i) =>
        `<option value="${i + 1}"${a.kind === i + 1 ? ' selected' : ''}>${kind}</option>`,
    )
    .join('')}</select></label>
    ${field('Contract address', 'asset-contract', a.contract, addressAttrs)}${a.kind >= 2 ? field('Token ID', 'asset-id', a.id, integerAttrs) : ''}
    <div class="ws-actions">${submit('Add asset')}</div></form>`;
  const scanned = s.record?.cursor;
  const range =
    !scanned && !s.scanStart
      ? `<label class="ws-field"><span>Search range</span><select name="range">
    <option value="recent">Recent transfers · about one week</option><option value="full">Entire address history</option></select></label>`
      : '';
  const scanForm = `<form data-form="scan">${range}
    <div class="ws-actions">${s.scanning ? action('Pause scan', 'pause') : submit(scanned ? 'Resume scan' : 'Scan transfers')}</div></form>
    ${s.scanNote ? note(e(s.scanNote)) : ''}`;
  return `<section class="ws-panel"><div class="ws-panel-heading"><h2>Assets</h2>${action('Refresh', 'refresh')}</div>${summary}
    ${more('scan', 'Find received tokens', scanForm, s)}${more('asset', 'Add a token manually', assetForm, s)}</section>`;
}

function transferPanel(s) {
  const p = s.signed ?? s.request;
  if (!p && !s.draft) return '';
  let body, title;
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
    const expiry = BigInt(w.deadline);
    const expiryText =
      expiry <= 8640000000000n ? new Date(Number(expiry) * 1000).toLocaleString() : w.deadline;
    const review = `<dl class="ws-list">${row('Network', NETWORK.name)}${row('Amount', describeTransferAmount(w))}${row('To', w.recipient)}${row('From vault', p.vault)}
      ${w.kind !== 0 ? row('Token contract', w.token) : ''}${w.kind >= 2 ? row('Token ID', w.tokenId) : ''}${row('Expires', expiryText)}</dl>`;
    let controls;
    if (s.sendHash)
      controls =
        (s.receipt ? '' : action('Check confirmation', 'receipt')) +
        action('Done', 'cancel-transfer');
    else if (s.signed)
      controls =
        (s.verified ? action('Submit with wallet', 'broadcast', true) : '') +
        action('Save signed file', 'export-signed', !s.verified) +
        action('Close', 'cancel-transfer');
    else
      controls =
        (s.mode === 'owner' ? action('Sign transfer', 'sign', true) : '') +
        action('Save unsigned request', 'export-request', s.mode !== 'owner') +
        action(s.draft ? 'Edit' : 'Close', s.draft ? 'edit' : 'cancel-transfer');
    body = `${review}${s.sendHash ? note(txLink(s.sendHash)) : s.signed ? note('Anyone with this file can submit the transfer shown above before it expires.') : s.mode === 'watch' ? note('Open the unsigned request on your signing device, then bring the signed file back here.') : ''}
      <div class="ws-actions">${controls}</div>`;
  } else {
    const { asset, amount, recipient } = s.draft;
    title = `${s.mode === 'owner' ? 'Send' : 'Prepare transfer of'} ${e(assetLabel(asset))}`;
    const units =
      asset.kind === 1 && asset.decimals == null
        ? 'Amount in base units'
        : asset.kind === 3
          ? 'Quantity'
          : 'Amount';
    body = `${note(`Available · ${e(balance(asset))} ${e(assetLabel(asset))}`)}<form data-form="prepare">
      ${field('Recipient address', 'recipient', recipient, addressAttrs)}
      ${asset.kind === 2 ? '' : field(units, 'amount', amount, 'inputmode="decimal" autocomplete="off" maxlength="340"')}
      <div class="ws-actions">${submit('Review transfer')}${action('Cancel', 'cancel-transfer')}</div></form>`;
  }
  return `<section class="ws-panel ws-transfer" id="transfer-panel"><h2 tabindex="-1">${title}</h2>${body}</section>`;
}

export function panelMarkup(s) {
  const status = s.error || s.pending || s.message;
  const inventory = !s.mismatch && (s.mode === 'watch' || !!s.verified);
  const canImportRequest = s.address && s.mode === 'owner' && !s.mismatch && !s.absent;
  const files =
    !s.draft && !s.request && !s.signed && (canImportRequest || s.verified)
      ? more(
          'files',
          'Transfer files',
          (canImportRequest
            ? fileForm('unsigned', 'Unsigned request to sign on this device')
            : '') + (s.verified ? fileForm('signed', 'Signed transfer to submit') : ''),
          s,
        )
      : '';
  const watchTools =
    s.mode === 'watch'
      ? more(
          'list',
          'Manage watched addresses',
          (s.watch.length > 1
            ? `<label class="ws-field"><span>Address</span><select name="switch-address">${s.watch.map(({ address }) => `<option value="${e(address)}"${address === s.address ? ' selected' : ''}>${e(address)}</option>`).join('')}</select></label>`
            : '') + action('Remove from this device', 'forget'),
          s,
        )
      : '';
  return `<div class="vault-workspace ws-page">${identityPanel(s)}
    <p class="ws-feedback" aria-live="polite" role="${s.error ? 'alert' : 'status'}"${status ? '' : ' hidden'}>${e(status)}</p>
    ${transferPanel(s)}${inventory ? assetsPanel(s) : ''}${keyDetails(s.mode === 'owner' ? s.keys : s.verified)}${files || watchTools ? `<section class="ws-tools">${files}${watchTools}</section>` : ''}</div>`;
}
