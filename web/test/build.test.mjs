// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { mainnet } from 'viem/chains';
import { indexedHoldings } from '../src/assets.mjs';
import { publicClient } from '../src/chain.mjs';
import { NETWORKS } from '../src/network.mjs';

const web = new URL('../', import.meta.url);
execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', web))]);
const html = readFileSync(new URL('../dist/index.html', web), 'utf8');
const [tag, policy] = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
const directives = new Map(policy.split('; ').map((directive) => {
  const [name, ...sources] = directive.split(' ');
  return [name, sources];
}));
const between = (open, close) => {
  const start = html.indexOf(open) + open.length;
  return html.slice(start, html.indexOf(close, start));
};
const only = (text) => [`'sha256-${createHash('sha256').update(text).digest('base64')}'`];

test('the policy applies from the top of the page and runs only the bundled script and stylesheet', () => {
  assert.ok(html.startsWith(`<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  ${tag}\n`));
  assert.deepEqual(directives.get('default-src'), ["'none'"]);
  assert.deepEqual(directives.get('script-src'), only(between('<script id="application">', '</script>')));
  assert.deepEqual(directives.get('style-src'), only(between('<style id="styles">', '</style>')));
});

test('worker changes alter the application hash and CRLF styles keep the same style hash', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'brainpq-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(web, join(root, 'web'), { recursive: true });
  for (const file of ['LICENSE', 'package.json']) cpSync(new URL('../' + file, web), join(root, file));
  for (const dir of ['contracts', 'node_modules']) {
    symlinkSync(fileURLToPath(new URL('../' + dir, web)), join(root, dir), 'junction');
  }
  const css = join(root, 'web/src/style.css');
  writeFileSync(css, readFileSync(css, 'utf8').replace(/\r?\n/g, '\r\n'));
  let previousScript = directives.get('script-src')[0];
  for (const name of [null, 'key-worker', 'strength-worker']) {
    if (name) writeFileSync(join(root, 'web/src/' + name + '.mjs'), '\nself.close();\n', { flag: 'a' });
    execFileSync(process.execPath, [join(root, 'web/build.mjs')]);
    const built = readFileSync(join(root, 'dist/index.html'), 'utf8');
    const [, script, style] = built.match(/script-src ('sha256-[^']+'); style-src ('sha256-[^']+')/);
    if (name) assert.notEqual(script, previousScript, name);
    else assert.equal(built, html, 'CRLF input produces the same standalone client');
    assert.equal(style, directives.get('style-src')[0]);
    assert.ok(!built.includes('\r'));
    previousScript = script;
  }
});

test('the page has no other script, stylesheet, inline style or event handler for the policy to block', () => {
  const template = readFileSync(new URL('index.html', web), 'utf8');
  const data = / type="application\/(?:ld\+json|octet-stream)"/;
  assert.deepEqual(template.match(/<script[^>]*>/g).filter((open) => !data.test(open)), ['<script id="application">']);
  assert.deepEqual(template.match(/<style[^>]*>/g), ['<style id="styles">']);
  const sources = readdirSync(new URL('src/', web)).filter((name) => name.endsWith('.mjs'));
  for (const file of ['index.html', ...sources.map((name) => 'src/' + name)]) {
    assert.doesNotMatch(readFileSync(new URL(file, web), 'utf8'), /\s(?:style|on[a-z]+)=["'`$]/, file);
  }
});

test('offline copies carry the same policy', () => {
  const offline = between('<script id="offline-template" type="application/octet-stream">', '</script>');
  assert.ok(Buffer.from(offline, 'base64').toString().includes(tag));
});

test('the page may contact exactly the endpoints the client uses', async (t) => {
  // The tip dialog confirms on viem's default mainnet RPC.
  const contacted = new Set([new URL(mainnet.rpcUrls.default.http[0]).origin]);
  t.mock.method(globalThis, 'fetch', async (input) => {
    contacted.add(new URL(input.url ?? input).origin);
    throw new Error('offline');
  });
  for (const network of NETWORKS) {
    await assert.rejects(publicClient(network).getBlockNumber());
    if (network.blockscout) {
      await assert.rejects(indexedHoldings('0x' + '11'.repeat(20), AbortSignal.timeout(5000), network).next());
    }
  }
  assert.deepEqual(directives.get('connect-src').toSorted(), [...contacted].toSorted());
});
