// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { durationAtOneGuessPerSecond, estimateInput } from '../src/strength.mjs';

test('scores dictionary matches, repeated patterns and mixed random-looking inputs differently', () => {
  const weak = estimateInput('password123');
  assert.equal(weak.level, 1);
  assert.ok(weak.bits < 12);
  assert.match(weak.duration, /minutes/);
  assert.ok(estimateInput('x'.repeat(40)).bits < 20);
  const longer = estimateInput('x7Fn.fq27ZwHE8!z?AVtN30Q{m');
  assert.ok(longer.bits > weak.bits);
  assert.ok(longer.level >= 4);
  assert.match(longer.duration, /years/);
});

test('only estimates below 40 bits ask for confirmation before continuing', () => {
  for (const [input, tone] of [
    ['password123', 'low'],
    ['Tr0ub4dor&3', 'low'],
    ['correct horse battery', 'middle'],
    ['correct horse battery staple', 'high'],
    ['한국어로 고른 문장', 'neutral'],
  ]) {
    const result = estimateInput(input);
    assert.equal(result.tone, tone);
    assert.equal(tone === 'low', result.bits !== null && result.bits < 40);
  }
});

test('the weak-passphrase warning stays hidden below the submit button until it is needed', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const form = html.match(/<form id="key-form"[^]*?<\/form>/)[0];
  const warning = form.match(/<div[^>]+id="weak-warning"[^]*?<\/div>/)[0];
  assert.match(warning, /^<div[^>]+role="alert" hidden>/);
  assert.match(warning, /Creating a vault\?<\/strong> Add more independently generated words/);
  assert.match(warning, /Opening a vault\?<\/strong> Use your original passphrase and the same email salt, if you used one/);
  assert.match(warning, /<button[^>]+type="button"[^>]*>I understand the risk and continue<\/button>/);
  assert.ok(form.indexOf('id="derive"') < form.indexOf('id="weak-warning"'));
});

test('private-email credit excludes hints, tags, domains, short names and related inputs', () => {
  const phrase = 'public test phrase';
  const email = 'hummingbird@example.invalid';
  const plain = estimateInput(phrase, email);
  const opted = estimateInput(phrase, email, true);
  assert.equal(plain.emailBits, 0);
  assert.ok(opted.bits > plain.bits);
  assert.ok(opted.emailBits > 0 && opted.emailBits <= 32);
  assert.deepEqual(estimateInput(phrase, 'HUMMINGBIRD+TAG@example.invalid', true), opted);
  for (const alias of ['a+long-alias', 'test', 'public.name', 'best-test-name', '한국어메일']) {
    assert.equal(estimateInput(phrase, alias + '@example.invalid', true).emailBits, 0);
  }
  assert.equal(estimateInput(phrase, 'unrelated', true).emailBits, 0);
  assert.equal(estimateInput(phrase, 'invalid@a@b', true).emailBits, 0);
  assert.ok(estimateInput('hummingbird', email).bits < estimateInput('hummingbird').bits);
});

test('withholds numbers outside coverage and uses recovery-compatible Unicode normalization', () => {
  for (const input of ['', '한국어로 고른 문장', 'x'.repeat(129)]) {
    const result = estimateInput(input, 'distinct-private@example.invalid', true);
    assert.equal(result.bits, null);
    assert.equal(result.emailBits, 0);
    assert.equal(result.duration, undefined);
  }
  assert.deepEqual(estimateInput('ｐａｓｓｗｏｒｄ'), estimateInput('password'));
});

test('reads large guessing times in compact years and rounds across unit boundaries', () => {
  for (const [years, expected] of [
    [1, '≈1 year'], [120, '≈120 years'], [999, '≈1K years'],
    [6.3e6, '≈6.3M years'], [4e9, '≈4B years'], [1e12, '≈1T years'],
    [5e20, '≈500 quintillion years'], [1e30, '≈1 nonillion years'],
  ]) {
    assert.equal(durationAtOneGuessPerSecond(Math.log2(years * 31557600)), expected);
  }
});
