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
