// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { RECIPIENT, donationWei, requestDonation } from '../src/donation.mjs';

const account = '0x0000000000000000000000000000000000000001';
const signal = new AbortController().signal;

test('tips preserve the exact ETH amount down to one wei', () => {
  assert.equal(donationWei('.000000000000000001'), 1n);
  assert.equal(donationWei('0.123456789123456789'), 123456789123456789n);
  for (const invalid of ['0.00', '-1', '1e3', '', '0.0000000000000000001'])
    assert.throws(() => donationWei(invalid));
});

test('the wallet reviews the exact tip and recipient on Ethereum mainnet', async () => {
  let chainId = '0xaa36a7', sends = 0;
  const provider = {
    async request({ method, params }) {
      switch (method) {
        case 'eth_requestAccounts': return [account];
        case 'eth_chainId': return chainId;
        case 'wallet_switchEthereumChain':
          assert.deepEqual(params, [{ chainId: '0x1' }]);
          chainId = params[0].chainId;
          return null;
        case 'eth_sendTransaction':
          assert.equal(chainId, '0x1');
          assert.deepEqual(params, [{ chainId, from: account, to: RECIPIENT, value: '0x1' }]);
          sends++;
          return 'submitted';
        default: assert.fail(method);
      }
    },
  };
  assert.equal(await requestDonation(provider, 1n, signal), 'submitted');
  assert.equal(sends, 1);
});

test('a declined or ineffective switch never requests a donation transaction', async () => {
  for (const deny of [true, false]) {
    const calls = [];
    const provider = {
      async request({ method }) {
        calls.push(method);
        if (method === 'eth_requestAccounts') return [account];
        if (method === 'eth_chainId') return '0xaa36a7';
        if (method === 'wallet_switchEthereumChain' && deny) throw { code: 4001 };
      },
    };
    await assert.rejects(requestDonation(provider, 1n, signal));
    assert.ok(!calls.includes('eth_sendTransaction'));
  }
});
