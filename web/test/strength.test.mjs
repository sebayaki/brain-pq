// SPDX-License-Identifier: BUSL-1.1
import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateInput } from '../src/strength.mjs';

test('only a private, distinct mailbox can contribute to the displayed estimate', () => {
  const phrase = 'public test phrase';
  const email = 'hummingbird@example.invalid';
  const plain = estimateInput(phrase, '', false);
  assert.deepEqual(estimateInput(phrase, email, false), plain);
  assert.deepEqual(estimateInput(phrase, 'test@example.invalid', true), plain);
  assert.deepEqual(estimateInput(phrase, 'a+long-alias@example.invalid', true), plain);
  assert.ok(estimateInput(phrase, email, true).level > plain.level);
  assert.equal(estimateInput('', email, true).level, 0);
  assert.ok(estimateInput('x'.repeat(40), '', false).level < 3);
});
