// SPDX-License-Identifier: MIT
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainnet } from 'viem/chains';
import { NETWORKS } from './src/network.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const web = join(root, 'web');
const dist = join(root, 'dist');
// HTML parsers normalize line endings before CSP hashes inline content.
const readText = async (path) => (await readFile(path, 'utf8')).replace(/\r\n?/g, '\n');
async function bundle(entry, define) {
  const result = await build({
    entryPoints: [join(web, 'src', entry)],
    absWorkingDir: root,
    platform: 'browser',
    bundle: true,
    treeShaking: true,
    write: false,
    format: 'iife',
    target: 'es2022',
    minify: true,
    define,
    legalComments: 'none',
    metafile: true,
  });
  return { code: result.outputFiles[0].text, inputs: Object.keys(result.metafile.inputs) };
}
const [worker, estimator, rawTemplate, baseStyles, flowStyles, portfolioStyles, walletStyles, diagram, mark] =
  await Promise.all([
    bundle('key-worker.mjs'),
    bundle('strength-worker.mjs'),
    readText(join(web, 'index.html')),
    readText(join(web, 'src/style.css')),
    readText(join(web, 'src/key-flow.css')),
    readText(join(web, 'src/portfolio.css')),
    readText(join(web, 'src/wallet-picker.css')),
    readText(join(web, 'assets/dual-signature.svg')),
    readText(join(web, 'assets/mark.svg')),
  ]);
// Both workers are literals inside the application script covered by script-src.
const client = await bundle('app.mjs', {
  KEY_WORKER_SOURCE: JSON.stringify(worker.code),
  STRENGTH_WORKER_SOURCE: JSON.stringify(estimator.code),
});
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a numeric release version.');
// Bake the same version into the served page and the template used for offline copies.
const template = rawTemplate.replace('{{VERSION}}', version);
// Collect the license for each package with actual bundled modules, including nested versions.
const packages = new Set();
for (const input of [...client.inputs, ...worker.inputs, ...estimator.inputs]) {
  const m = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (m) packages.add(m[1]);
}
const notices = [
  'The MIT license below also applies to the GitHub mark from Octicons, copyright (c) 2026 GitHub Inc.',
  await readText(join(root, 'LICENSE')),
];
for (const path of [...packages].sort()) {
  const directory = join(root, path);
  const { name, version } = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
  const files = (await readdir(directory))
    .filter((n) => /^(?:licen[cs]e|copying|notice)(?:$|[.-])/i.test(n))
    .sort();
  if (!files.length) throw new Error('License text missing for ' + name + ' ' + version);
  for (const file of files)
    notices.push(name + ' ' + version + '\n' + (await readText(join(directory, file))));
}
const escapeScript = (code) => code.replace(/<\/script/gi, '<\\/script');
const styles = [baseStyles, flowStyles, portfolioStyles, walletStyles].join('\n');
const app = escapeScript(client.code);
// The page runs only this script and stylesheet, starts workers only from blobs it builds itself,
// and contacts only the endpoints the client names: each network's RPC providers and token index,
// and viem's default mainnet RPC, which confirms a tip. A meta element cannot carry frame-ancestors.
const only = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const endpoints = [
  ...NETWORKS.flatMap((network) => [...network.rpcUrls.default.http, network.blockscout]),
  mainnet.rpcUrls.default.http[0],
].filter(Boolean);
const policy = [
  "default-src 'none'",
  'script-src ' + only(app),
  'style-src ' + only(styles),
  'img-src data:',
  'connect-src ' + [...new Set(endpoints.map((url) => new URL(url).origin))].join(' '),
  'worker-src blob:',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
// Like the version, the policy is part of the template, so offline copies carry it unchanged.
const page = template
  .replace('{{DIAGRAM}}', () => diagram.trimEnd())
  .replace('{{CSP}}', () => policy);
const parts = {
  TEMPLATE: Buffer.from(page).toString('base64'),
  MARK: 'data:image/svg+xml;base64,' + Buffer.from(mark).toString('base64'),
  STYLES: styles,
  APP: app,
  NOTICES: notices
    .join('\n\n')
    .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]),
};
const html = page.replace(/\{\{([A-Z]+)\}\}/g, (_, name) => {
  if (!(name in parts)) throw new Error('Unknown HTML slot ' + name);
  return parts[name];
});
await mkdir(dist, { recursive: true });
await copyFile(join(web, 'assets/social-card.png'), join(dist, 'social-card.png'));
await writeFile(join(dist, 'index.html'), html);
await writeFile(
  join(dist, 'SHA256SUMS.txt'),
  createHash('sha256').update(html).digest('hex') + '  index.html\n',
);
console.log(
  relative(root, join(dist, 'index.html')) +
    ' · ' +
    Buffer.byteLength(html).toLocaleString('en-US') +
    ' bytes',
);
