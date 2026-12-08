// SPDX-License-Identifier: BUSL-1.1
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextPagesVersion } from '../../scripts/pages-version.mjs';

test('starts at 0.1.0 and defaults to a single patch increment', () => {
  assert.equal(nextPagesVersion('0.1.0'), '0.1.0');
  assert.equal(nextPagesVersion('0.8.1', '0.8.1'), '0.8.2');
  assert.equal(nextPagesVersion('0.9.0', '0.8.1'), '0.9.0');
  assert.equal(nextPagesVersion('1.0.0', '0.9.0'), '1.0.0');
  assert.throws(() => nextPagesVersion('1.0.0'));
  assert.equal(nextPagesVersion('1.4.9', '1.4.9'), '1.4.10');
  assert.throws(() => nextPagesVersion('2.0.0'));
});

test('honors explicit package version increments and rejects invalid release sequences', () => {
  for (const version of ['1.2.4', '1.3.0', '2.0.0'])
    assert.equal(nextPagesVersion(version, '1.2.3'), version);
  for (const version of ['1.2.2', '1.02.4', '1.2.5', '1.3.1', '1.2.4-rc.1', '2.0.1'])
    assert.throws(() => nextPagesVersion(version, '1.2.3'));
});
