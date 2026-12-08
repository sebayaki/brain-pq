// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const repo = 'repos/sebayaki/brain-pq';
const workflow = repo + '/actions/workflows/pages.yml';
const site = 'https://brainpq.sebayaki.com/';

function api(path, ...args) {
  const body = execFileSync('gh', [
    'api', '--hostname', 'github.com', '-H', 'X-GitHub-Api-Version: 2026-03-10', path, ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  return JSON.parse(body);
}

export async function deployPages(request = api, wait = delay) {
  const tip = request(repo + '/commits/main');
  const { workflow_runs } = request(workflow + '/runs?branch=main&event=workflow_dispatch&per_page=10');
  // The version job can add a patch commit after the dispatch.
  const sources = [tip.sha];
  if (/^Release v\d+\.\d+\.\d+$/.test(tip.commit.message.trim()) && tip.parents.length === 1)
    sources.push(tip.parents[0].sha);
  const active = workflow_runs.find(run => run.status !== 'completed' && sources.includes(run.head_sha));
  const run = active ?? request(workflow + '/dispatches', '-f', 'ref=main');
  const id = run.workflow_run_id ?? run.id;
  if (!Number.isSafeInteger(id)) throw new Error('GitHub did not return a workflow run ID. Check the Pages workflow.');
  const path = repo + '/actions/runs/' + id;
  console.log(run.html_url);
  let lastStatus;
  let approved = false;
  for (;;) {
    const { status, conclusion } = request(path);
    if (status === 'completed') {
      if (conclusion !== 'success') throw new Error('Pages deployment ended with ' + conclusion + '.');
      console.log('Published ' + site);
      return;
    }
    if (status !== lastStatus) console.log('Pages workflow ' + status);
    lastStatus = status;
    if (status === 'waiting' && !approved) {
      const reviewPath = path + '/pending_deployments';
      const review = request(reviewPath).find(item => item.environment.name === 'github-pages');
      if (review) {
        if (!review.current_user_can_approve)
          throw new Error('A required GitHub reviewer can run npm run deploy to approve this waiting deployment.');
        request(reviewPath, '-F', 'environment_ids[]=' + review.environment.id, '-f', 'state=approved',
          '-f', 'comment=Publish the requested BrainPQ Pages release.');
        approved = true;
      }
    }
    await wait(5000);
  }
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 2)
      throw new Error('Use npm run deploy for the site or npm run deploy:contract -- <network> for contracts.');
    await deployPages();
  } catch (error) {
    console.error(error.code === 'ENOENT' ? 'The GitHub CLI (gh) is required to deploy the site.' : error.message);
    process.exitCode = 1;
  }
}
