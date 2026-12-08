// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const readJSON = (file) => JSON.parse(readFileSync(file, 'utf8'));

export function nextPagesVersion(version, previous) {
  if (!stable.test(version)) throw new Error('Expected a stable package version.');
  if (!previous) {
    if (version !== '0.1.0') throw new Error('The first development release must be 0.1.0.');
    return version;
  }
  const [major, minor, patch] = previous.split('.').map(BigInt);
  const nextPatch = `${major}.${minor}.${patch + 1n}`;
  if (version === previous) return nextPatch;
  if ([nextPatch, `${major}.${minor + 1n}.0`, `${major + 1n}.0.0`].includes(version))
    return version;
  throw new Error(`Choose a single patch, minor or major increment from ${previous}.`);
}

function packageVersion() {
  const { version } = readJSON('package.json');
  const lock = readJSON('package-lock.json');
  if (!version || version !== lock.version || version !== lock.packages[''].version)
    throw new Error('The package and lockfile versions must match.');
  return version;
}

function release(source) {
  const tip = git('rev-parse', 'origin/main');
  const releaseTag = (args) =>
    git('tag', '--sort=-version:refname', ...args)
      .split('\n')
      .find((name) => name.startsWith('v') && stable.test(name.slice(1)));
  const current = releaseTag(['--points-at', tip]);
  if (tip !== source) {
    // A retry after the automatic patch commit should reuse that exact release.
    if (!current || git('show', '-s', '--format=%P', tip) !== source ||
        git('show', '-s', '--format=%s', tip) !== `Release ${current}`)
      throw new Error('main has changed. Run npm run deploy to publish its latest commit.');
  }
  git('checkout', '--detach', tip);
  const version = packageVersion();
  if (current) {
    if (current !== 'v' + version) throw new Error('Release tag and package version differ.');
    return tip;
  }
  const previous = releaseTag(['--merged', tip])?.slice(1);
  const next = nextPagesVersion(version, previous);
  if (next !== version) {
    execFileSync('npm', ['version', 'patch', '--no-git-tag-version', '--ignore-scripts']);
    if (packageVersion() !== next) throw new Error('Unexpected npm patch version.');
    git('add', '--', 'package.json', 'package-lock.json');
    git('commit', '-m', `Release v${next}`);
  }
  git('tag', 'v' + next);
  git('push', '--atomic', 'origin', 'HEAD:refs/heads/main', `refs/tags/v${next}`);
  return git('rev-parse', 'HEAD');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const revision = release(process.env.GITHUB_SHA);
  appendFileSync(process.env.GITHUB_OUTPUT, `revision=${revision}\n`);
}
