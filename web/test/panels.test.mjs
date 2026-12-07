// SPDX-License-Identifier: BUSL-1.1
import assert from 'node:assert/strict';
import test from 'node:test';
import { zeroAddress } from 'viem';
import { panelMarkup } from '../src/panels.mjs';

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
  assert.match(invalid, /no deployed BrainPQ vault at this address on Sepolia/);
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

test('an unlocked vault offers send, review, sign and submit in the same session', () => {
  const session = { ...vault, mode: 'owner' };
  const recipient = '0x0000000000000000000000000000000000000022';
  const draft = { asset, recipient, amount: '1' };
  const request = {
    vault: address,
    withdrawal: {
      kind: 0,
      token: zeroAddress,
      recipient,
      amount: asset.balance.toString(),
      tokenId: '0',
      nonce: '0',
      deadline: '3600',
    },
  };
  const stages = [
    [{}, /data-action="send"/],
    [{ draft }, /Review transfer/],
    [{ draft, request }, /data-action="sign"/],
    [{ draft, request, signed: request }, /data-action="broadcast"/],
  ];
  for (const [state, action] of stages) {
    const html = panelMarkup({ ...session, ...state });
    assert.match(html, action);
    assert.doesNotMatch(
      html,
      /data-action="(?:open-files|export-request|export-signed)"|type="file"/,
    );
  }
});
