// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { deployPages } from '../../scripts/deploy-pages.mjs';

const repo = 'repos/sebayaki/brain-pq';
const workflow = repo + '/actions/workflows/pages.yml';
const run = { id: 17, html_url: 'https://github.com/sebayaki/brain-pq/actions/runs/17' };
const runPath = repo + '/actions/runs/17';
const tip = { sha: 'current', commit: { message: 'Update client' }, parents: [{ sha: 'parent' }] };

function github({ head = tip, runs = [], states, canApprove = true }) {
  const writes = [];
  function request(path, ...args) {
    if (args.length) writes.push([path, ...args]);
    if (path === repo + '/commits/main') return head;
    if (path.startsWith(workflow + '/runs?')) return { workflow_runs: runs };
    if (path === workflow + '/dispatches') return { workflow_run_id: run.id, html_url: run.html_url };
    if (path === runPath) return states.shift() ?? assert.fail('Unexpected extra poll');
    if (path === runPath + '/pending_deployments') {
      if (args.length) return [];
      return [{ environment: { name: 'github-pages', id: 5 }, current_user_can_approve: canApprove }];
    }
    assert.fail(path);
  }
  return { request, writes };
}

const noWait = async () => {};
const success = { status: 'completed', conclusion: 'success' };
const waiting = { status: 'waiting' };

test('dispatches main, approves the Pages environment once and waits for publication', async () => {
  const { request, writes } = github({
    runs: [{ ...run, head_sha: 'old', ...waiting }],
    states: [{ status: 'queued' }, waiting, waiting, success],
  });
  await deployPages(request, noWait);
  assert.deepEqual(writes, [
    [workflow + '/dispatches', '-f', 'ref=main'],
    [runPath + '/pending_deployments', '-F', 'environment_ids[]=5', '-f', 'state=approved',
      '-f', 'comment=Publish the requested BrainPQ Pages release.'],
  ]);
});

test('reuses an active main run including one that created its own patch commit', async () => {
  for (const head of [tip, { ...tip, sha: 'patch', commit: { message: 'Release v1.0.1' }, parents: [{ sha: tip.sha }] }]) {
    const { request, writes } = github({ head, runs: [{ ...run, head_sha: tip.sha, status: 'in_progress' }], states: [success] });
    await deployPages(request, noWait);
    assert.deepEqual(writes, []);
  }
});

test('reports a missing reviewer or an unsuccessful run without publishing', async () => {
  const runs = [{ ...run, head_sha: tip.sha, ...waiting }];
  for (const [state, message] of [[waiting, /required GitHub reviewer/], [{ status: 'completed', conclusion: 'failure' }, /failure/]]) {
    const { request, writes } = github({ runs, states: [state], canApprove: false });
    await assert.rejects(deployPages(request, noWait), message);
    assert.deepEqual(writes, []);
  }
});
