// SPDX-License-Identifier: BUSL-1.1
import { formatUnits } from 'viem';

const titles = ['ETH', 'ERC-20', 'ERC-721', 'ERC-1155'];
export const assetTitle = (kind) => titles[kind] ?? 'Asset';

export function escapeText(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c],
  );
}

export function shortAddress(address) {
  return address ? `${address.slice(0, 8)}…${address.slice(-6)}` : '';
}
const e = escapeText;

function button(text, action, secondary = false, disabled = false) {
  return `<button type="button" class="ws-${secondary ? 'secondary' : 'primary'}" data-action="${action}"${disabled ? ' disabled' : ''}>${text}</button>`;
}
function submit(text, secondary = false) {
  return `<button type="submit" class="ws-${secondary ? 'secondary' : 'primary'}">${text}</button>`;
}
function field(label, name, value = '', extra = '', type = 'text') {
  return `<label class="ws-field"><span>${label}</span><input type="${type}" name="${name}" value="${e(value)}" ${extra}></label>`;
}
function selectKind(name, kind, native) {
  return `<label class="ws-field"><span>Asset type</span><select name="${name}">${titles
    .map((label, i) =>
      !native && i === 0
        ? ''
        : `<option value="${i}"${Number(kind) === i ? ' selected' : ''}>${label}</option>`,
    )
    .join('')}</select></label>`;
}
const addressAttrs =
  'required minlength="42" maxlength="42" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="0x…"';
const numberAttrs = 'required inputmode="numeric" pattern="[0-9]+" autocomplete="off"';
const note = (text) => `<p class="ws-note">${text}</p>`;
const row = (label, value, mono = false) =>
  `<div><dt>${label}</dt><dd${mono ? ' class="ws-mono"' : ''}>${e(value)}</dd></div>`;

function vaultPicker(s) {
  if (!s.watch.length) return '';
  return `<label class="ws-field"><span>Watched address</span><select name="active-vault">${s.watch
    .map(
      (w) =>
        `<option value="${e(w.address)}"${w.address === s.active ? ' selected' : ''}>${e(w.address)}</option>`,
    )
    .join('')}</select></label>`;
}
function txStatus(hash) {
  return hash
    ? `<p class="ws-note">Transaction <a class="ws-mono" href="https://etherscan.io/tx/${e(hash)}" target="_blank" rel="noreferrer">${e(shortAddress(hash))} ↗</a></p>`
    : '';
}
function vaultPage(s) {
  return `<header class="ws-heading"><h1>Vaults</h1><p>Create a vault with your keys or keep an address in view.</p></header>
    <div class="ws-grid"><section class="ws-panel"><h2>Create a vault</h2>
      <dl class="ws-list">${row('Network', 'Ethereum Mainnet')}${row('Creation fee', '0.01 ETH + network gas')}${row('Signing keys', s.keys ? 'Ready on this device' : 'Locked')}</dl>
      ${s.predicted ? note(`Predicted address <span class="ws-mono">${e(s.predicted)}</span>`) : ''}
      ${!s.launched ? note('Vault creation opens when the official mainnet factory is deployed.') : ''}
      <div class="ws-actions">${s.keys ? button('Create vault', 'create', false, !s.launched) : button('Derive keys', 'keys')}</div>${txStatus(s.createHash)}
    </section><section class="ws-panel"><h2>Watch an address</h2>
      ${note('Saved on this device. Watching an address does not grant withdrawal access.')}
      <form data-form="watch">${field('Ethereum address', 'watch-address', s.watchInput, addressAttrs)}
        <div class="ws-actions">${submit('Watch address', true)}</div></form>
    </section></div>
    ${s.watch.length ? `<section class="ws-panel"><h2>Your watchlist</h2>${vaultPicker(s)}<div class="ws-actions">${button('View assets', 'assets')}${button('Remove address', 'remove', true)}</div></section>` : ''}`;
}

function assetsPage(s) {
  if (!s.active)
    return `<header class="ws-heading"><h1>Assets</h1><p>Balances and collectibles held at a watched address.</p></header>
    <section class="ws-panel"><h2>Choose an address</h2>${note('Add a public Ethereum address to read its balances.')} ${button('Watch an address', 'vault')}</section>`;
  const rows = (s.rows ?? [])
    .map((asset) => {
      const value =
        asset.balance === null
          ? 'Unavailable'
          : asset.decimals == null
            ? `${asset.balance} base units`
            : formatUnits(asset.balance, asset.decimals);
      const label = asset.symbol || assetTitle(asset.kind);
      const id = Number(asset.kind) >= 2 ? ` · #${e(asset.tokenId)}` : '';
      return `<li><div><strong>${e(label)}${id}</strong>${asset.contract ? `<small class="ws-mono" title="${e(asset.contract)}">${e(shortAddress(asset.contract))}</small>` : ''}</div><span class="ws-mono" title="${e(asset.error ?? '')}">${e(value)}</span></li>`;
    })
    .join('');
  return `<header class="ws-heading"><h1>Assets</h1><p>Read balances and discover tokens received on Ethereum.</p></header>
    <section class="ws-panel">${vaultPicker(s)}<div class="ws-actions">${button('Refresh balances', 'refresh')}${button('Prepare withdrawal', 'withdraw', true)}</div>
    ${s.block ? note(`Common balances at block ${e(s.block)}.`) : ''}
    ${rows ? `<ul class="ws-assets">${rows}</ul>` : note('Refresh to read ETH, USDC, USDT, DAI and saved assets from a public RPC.')}</section>
    <div class="ws-grid"><section class="ws-panel"><h2>Discover transfers</h2>
    ${note('Scan incoming transfer events in batches. Progress is saved on this device.')}
    <form data-form="scan">${field('Start block', 'scan-start', s.cursor ?? s.scanStart, numberAttrs + (s.cursor != null ? ' readonly' : ' placeholder="Vault creation block"'))}
    <div class="ws-actions">${s.pending.startsWith('Scanning incoming transfer events') ? button('Pause scan', 'stop-scan', true) : submit(s.cursor == null ? 'Scan transfers' : 'Resume scan', true)}</div></form>
    ${s.scanMessage ? note(e(s.scanMessage)) : ''}</section>
    <section class="ws-panel"><h2>Add an asset</h2><form data-form="asset">
    ${selectKind('asset-kind', s.asset.kind, false)}${field('Token contract', 'asset-contract', s.asset.contract, addressAttrs)}
    ${s.asset.kind >= 2 ? field('Token ID', 'asset-id', s.asset.id, numberAttrs) : ''}
    <div class="ws-actions">${submit('Add asset', true)}</div></form></section></div>`;
}

function withdrawalSummary(pkg) {
  const w = pkg.withdrawal;
  const amount =
    w.kind === 0
      ? formatUnits(BigInt(w.amount), 18) + ' ETH'
      : w.amount + (w.kind === 1 ? ' base units' : ' unit(s)');
  const expiry = BigInt(w.deadline);
  const date = expiry <= 8640000000000n ? new Date(Number(expiry) * 1000).toISOString() : '';
  return `<dl class="ws-list">${row('Network', 'Ethereum Mainnet · 1')}${row('Vault', pkg.vault, true)}${row('Asset', assetTitle(w.kind))}
  ${w.kind !== 0 ? row('Token contract', w.token, true) : ''}${w.kind >= 2 ? row('Token ID', w.tokenId, true) : ''}${row('Amount', amount, true)}
  ${row('Recipient', w.recipient, true)}${row('Nonce', w.nonce, true)}${row('Expiry', date ? `${date} (${w.deadline})` : w.deadline, true)}
  ${row('Signing digest', pkg.digest, true)}</dl>`;
}

function withdrawPage(s) {
  const f = s.draft;
  if (s.review || s.signed) {
    const p = s.signed ?? s.review;
    return `<header class="ws-heading"><h1>${s.signed ? 'Signed withdrawal' : 'Review withdrawal'}</h1><p>Confirm the vault, asset and recipient before continuing.</p></header>
    <section class="ws-panel">${withdrawalSummary(p)}
    ${
      s.signed
        ? `${note('Anyone holding this signed file can submit this exact withdrawal until it expires.')}${!s.launched ? note('Broadcast opens after the official mainnet factory deployment.') : ''}
      <div class="ws-actions">${button('Save signed file', 'export')}${button('Broadcast', 'broadcast', true, !s.launched || !!s.sendHash)}${button('Start over', 'edit', true)}</div>${txStatus(s.sendHash)}`
        : `${note('Offline review uses the address and nonce you entered. Confirm them against your vault before signing.')}
      <div class="ws-actions">${s.keys ? button('Sign with both keys', 'sign') : button('Derive keys', 'keys')}${button('Edit withdrawal', 'edit', true)}</div>`
    }
    </section>`;
  }
  return `<header class="ws-heading"><h1>Withdraw</h1><p>Authorize a transfer with both keys, or open a signed file.</p></header>
  <div class="ws-grid"><section class="ws-panel"><h2>Prepare a withdrawal</h2><form data-form="prepare">
  ${field('Vault address', 'vault', f.vault, addressAttrs)}
  ${selectKind('kind', f.kind, true)}${f.kind !== 0 ? field('Token contract', 'token', f.token, addressAttrs) : ''}
  ${f.kind >= 2 ? field('Token ID', 'tokenId', f.tokenId, numberAttrs) : ''}
  ${f.kind === 2 ? '' : field(f.kind === 0 ? 'Amount in ETH' : f.kind === 1 ? 'Amount in base units' : 'Units', 'amount', f.amount, f.kind === 0 ? 'required inputmode="decimal" autocomplete="off" placeholder="0.00"' : numberAttrs)}
  ${field('Recipient', 'recipient', f.recipient, addressAttrs)}
  <div class="ws-fields-pair">${field('Vault nonce', 'nonce', f.nonce, numberAttrs)}${field('Expiry · local time', 'deadline', f.deadline, 'required', 'datetime-local')}</div>
  <div class="ws-actions">${submit('Review withdrawal')}${button('Read vault nonce', 'nonce', true, !s.launched)}</div></form>
  </section><section class="ws-panel"><h2>Open a signed file</h2>${note('Review a withdrawal prepared on an offline device. Broadcasting requires a gas-paying Ethereum account.')}
  <form data-form="import"><label class="ws-field"><span>Withdrawal file</span><input type="file" name="signed-file" accept=".json,application/json" required></label>
  <div class="ws-actions">${submit('Review signed file', true)}</div></form></section></div>`;
}

export function panelMarkup(page, state) {
  const view = page === 'vault' ? vaultPage : page === 'assets' ? assetsPage : withdrawPage;
  const status = state.error || state.pending || state.message;
  return `<div class="ws-page">${view(state)}<p class="ws-feedback" role="${state.error ? 'alert' : 'status'}" aria-live="polite"${!status ? ' hidden' : ''}>${e(status)}</p></div>`;
}
