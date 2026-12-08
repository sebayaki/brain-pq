// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { panelMarkup } from '../src/panels.mjs';
import { networkFor } from '../src/network.mjs';

const address = '0x0000000000000000000000000000000000000011';
const asset = { kind: 0, contract: null, decimals: 18, balance: 10n ** 18n };
const vault = {
  address,
  verified: { slhKeyHash: '0x' + '11'.repeat(32), mlKeyHash: '0x' + '22'.repeat(32) },
  rows: [asset],
};

test('watched vaults offer unlock and balance lookup without a transfer column', () => {
  for (const state of [vault, { ...vault, rows: [], loading: true }]) {
    const html = panelMarkup({ ...state, mode: 'watch' });
    assert.match(html, /data-action="unlock"/);
    assert.match(html, /<table class="pf-ledger">/);
    assert.doesNotMatch(html, /data-action="(?:send|open-files)"|>Transfer<|type="file"/);
  }
});

test('warns about unsupported deposits above holdings only after vault verification', () => {
  for (const mode of ['owner', 'watch']) {
    const render = (state) => panelMarkup({ ...vault, mode, ...state });
    const holdings = render({}).split('id="holdings-title"')[1];
    assert.match(holdings, /class="pf-deposit-warning"[^>]*>.*?cannot withdraw.*?original CryptoPunks.*?<code>false<\/code>.*?<\/p>\s*<table/);
    assert.match(render({ rows: [], discovery: 'complete' }), /class="pf-deposit-warning"[\s\S]*?No holdings found/);
    assert.doesNotMatch(render({ verified: null, absent: true }), /pf-deposit-warning/);
    assert.doesNotMatch(render({ verified: null, checkingVerification: true }), /pf-deposit-warning/);
  }
});

test('shows the unaudited preview warning below the vault address and describes the copy button', () => {
  const states = [
    { mode: 'owner', address, absent: true },
    { mode: 'owner', ...vault },
    { mode: 'watch', ...vault, copied: true },
  ];
  for (const state of states) {
    const html = panelMarkup(state);
    const warning = html.match(/<p[^>]+id="vault-address-risk"[^>]*>.*?<\/p>/s);
    assert.ok(warning);
    assert.match(warning[0], /Unaudited research preview\./);
    assert.match(warning[0], /Use it at your own risk\. <a href="https:\/\/github\.com\/sebayaki\/brain-pq" target="_blank" rel="noreferrer">Review codebase<\/a>/);
    const addressIndex = html.indexOf(`<code>${address}</code>`);
    const copyIndex = html.indexOf('data-action="copy"');
    assert.ok(addressIndex >= 0 && addressIndex < copyIndex && copyIndex < warning.index);
    assert.match(html, /<button[^>]+data-action="copy"[^>]+aria-describedby="vault-address-risk"/);
  }
});

test('checks vault identity before displaying any holdings, including cached holdings', () => {
  const watch = { ...vault, mode: 'watch', verified: null };
  const checking = panelMarkup({ ...watch, checkingVerification: true });
  const invalid = panelMarkup({ ...watch, watchInvalid: true });
  const failed = panelMarkup({ ...watch, connectionError: 'Reconnect and try again.' });
  for (const html of [checking, invalid, failed]) {
    assert.ok(html.includes(address));
    assert.doesNotMatch(html, /ETH balance|Holdings|Public key fingerprints|data-action="(?:open-asset|send|unlock)"/);
  }
  assert.match(checking, /Checking vault/);
  assert.match(invalid, /No deployed BrainPQ vault was found at this address/);
  const partial = panelMarkup({ ...watch, watchInvalid: true, scanErrors: true });
  assert.match(partial, /Vault search incomplete/);
  assert.match(partial, /data-action="scan"/);
  assert.match(invalid, /data-action="edit-watch"/);
  assert.match(invalid, /data-action="new-vault"/);
  assert.match(failed, /Reconnect and try again/);
  assert.match(failed, /data-action="retry"/);
  assert.doesNotMatch(failed, /Vault not found|data-action="new-vault"/);
});

test('offers creation only for new vaults and allows mismatched unlock inputs to be retried', () => {
  const owner = { address, mode: 'owner' };
  const ready = panelMarkup({ ...owner, absent: true });
  assert.match(ready, /Create your vault/);
  assert.match(ready, /data-action="create"/);
  const mismatch = panelMarkup({ ...owner, mismatch: true });
  assert.match(mismatch, /data-action="retry-unlock"/);
  assert.doesNotMatch(mismatch, /data-action="create"|Predicted vault address|Holdings/);
});

test('places the chain picker only after passphrase lookup settles', () => {
  const render = (state) => panelMarkup({ mode: 'owner', address, ...state });
  for (const state of [
    { checkingVerification: true },
    { absent: true, scanning: true },
    { absent: true, scanning: true, foundChains: [8453] },
    { scanning: true, connectionError: 'RPC unavailable' },
  ]) {
    const html = render(state);
    assert.match(html, /role="status"[^>]*>[\s\S]*?Checking for your vault/);
    assert.doesNotMatch(html, /class="chain-trigger"|data-action="(?:create|copy|refresh)"|Ready to create|role="alert"/);
    assert.match(html, /data-action="exit"/);
    assert.ok(!html.includes(address));
  }
  for (const state of [{ verified: true }, { connectionError: 'RPC unavailable' }, {}]) {
    const [header, content] = render(state).split('</header>');
    assert.match(header, /class="chain-trigger"/);
    assert.doesNotMatch(content, /class="chain-trigger"/);
  }
  for (const state of [{ absent: true }, { absent: true, scanning: true, userSelected: true }]) {
    const [header, content] = render(state).split('</header>');
    assert.doesNotMatch(header, /class="chain-trigger"/);
    assert.match(content, /class="pf-chain-actions"><div class="chain-picker">[\s\S]*?data-action="create"/);
  }
});

test('asks for fresh recovery inputs and explicit loss acknowledgement before wallet selection', () => {
  const creating = { mode: 'owner', address, network: networkFor('sepolia'), absent: true, dialog: 'recovery' };
  const html = panelMarkup(creating);
  assert.match(html, /data-form="recovery"/);
  assert.match(html, /name="recovery-passphrase" type="password"[^>]*required/);
  assert.match(html, /name="recovery-email" type="text" inputmode="email"[^>]*autocorrect="off"/);
  assert.doesNotMatch(html, /name="recovery-email"[^>]*required|name="(?:recovery-passphrase|recovery-email)"[^>]*value=/);
  assert.match(html, /type="checkbox" name="loss-ack" required/);
  assert.doesNotMatch(html, /name="loss-ack"[^>]*checked|class="wallet-picker"/);
  assert.match(html, /Anyone with these inputs can withdraw/);
  assert.match(html, /publishes your ML-DSA public key onchain/);
  assert.match(html, /pays only network gas/);
  const pending = panelMarkup({ ...creating, pending: 'Checking your vault address…' });
  assert.doesNotMatch(pending, /data-form="recovery"/);
  assert.match(pending, /data-action="close-dialog"/);
  assert.match(pending, /<key-derivation-progress>/);
  assert.doesNotMatch(html, /<key-derivation-progress>/);
  const hash = '0x' + 'de'.repeat(32);
  const submitted = panelMarkup({ ...creating, dialog: null, walletOperation: 'create',
    pending: 'Waiting for confirmation on Sepolia…', createHash: hash });
  assert.match(submitted, /pf-creation-main[\s\S]*?pf-wallet-status[\s\S]*?Waiting for confirmation on Sepolia/);
  assert.ok(submitted.includes('/tx/' + hash));
  assert.doesNotMatch(submitted, /Ready to create|data-action="create"|class="pf-status"/);
  const retry = panelMarkup({ ...creating, dialogError: 'These inputs recover a different vault address.' });
  assert.match(retry, /role="alert"/);
  assert.match(retry, /data-action="start-over"/);
});

test('an unlocked vault shows the selected token amount from review through confirmation', () => {
  const token = { ...asset, kind: 1, contract: '0x0000000000000000000000000000000000000033', symbol: 'TEST12' };
  const session = { ...vault, mode: 'owner', network: networkFor('sepolia'), rows: [asset, token] };
  const recipient = '0x0000000000000000000000000000000000000022';
  const draft = { asset: token, recipient, amount: '1.0000' };
  const request = {
    vault: address,
    chainId: 11155111,
    withdrawal: {
      kind: 1,
      token: token.contract,
      recipient,
      amount: token.balance.toString(),
      tokenId: '0',
      nonce: '0',
      deadline: '3600',
    },
  };
  const render = (state) => panelMarkup({ ...session, ...state });
  const waiting = render({ signed: request, walletOperation: 'withdraw', pending: 'Approve in wallet…' });
  assert.match(waiting, /pf-action-row"><div class="pf-wallet-status" role="status">/);
  assert.doesNotMatch(waiting, /data-action="broadcast"|class="pf-status"/);
  const preparing = render({ draft, pending: 'Preparing transfer…', transferStep: 'prepare' });
  assert.match(preparing, /data-form="prepare"[\s\S]*?pf-busy-button[^>]*disabled[\s\S]*?Preparing review…/);
  assert.doesNotMatch(preparing, /class="pf-status"/);
  for (const [step, slh, ml] of [
    ['sign', 'Waiting', 'Waiting'],
    ['slh', 'Signing', 'Waiting'],
    ['ml', 'Signed', 'Signing'],
  ]) {
    const signing = render({ draft, request, pending: 'Signing with both keys…', transferStep: step });
    assert.match(signing, /pf-busy-button[^>]*disabled[\s\S]*?Signing locally…/);
    assert.ok(signing.includes('<strong>SLH-DSA</strong><small>' + slh + '</small>'));
    assert.ok(signing.includes('<strong>ML-DSA</strong><small>' + ml + '</small>'));
    assert.doesNotMatch(signing, /class="pf-status"|data-action="(?:sign|broadcast)"/);
  }
  const stages = [
    [{}, /data-action="send"/],
    [{ draft }, /Review transfer/],
    [{ draft, request }, /data-action="sign"/],
    [{ draft, request, signed: request }, /data-action="broadcast"/],
    [{ draft, request, signed: request, sendHash: '0x' + '33'.repeat(32), receipt: 'success' }, /Transfer confirmed/],
  ];
  for (const [state, action] of stages) {
    const html = render(state);
    assert.match(html, action);
    if (state.request) assert.match(html, /class="pf-send-amount">1 TEST12<\/p>/);
    if (state.signed && !state.sendHash) {
      assert.match(html, /Both post-quantum keys[\s\S]*?Any wallet on Sepolia[\s\S]*?data-action="broadcast"/);
    } else {
      assert.doesNotMatch(html, /class="pf-signed-note"/);
    }
    assert.doesNotMatch(
      html,
      /data-action="(?:open-files|export-request|export-signed)"|type="file"/,
    );
  }
});
