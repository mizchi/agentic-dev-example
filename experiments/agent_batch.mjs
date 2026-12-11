import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { devCheckpoint, linearCommits, requireSigner, taskGroups, workerCommit } from './agent_commits.mjs';
import { publish, readEvents } from './events.mjs';

const devRef = 'refs/heads/dev';
const mainRef = 'refs/heads/main';
const commitId = /^[0-9a-f]{40}$/;

function run(command, ...args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trimEnd();
}

const git = (...args) => run('git', ...args);

function heads(...refs) {
  return Object.fromEntries(git('ls-remote', 'origin', ...refs).split('\n').filter(Boolean).map(line => {
    const [sha, ref] = line.split('\t');
    if (!commitId.test(sha)) throw new Error('Expected a full commit SHA for ' + ref);
    return [ref, sha];
  }));
}

function requireAncestor(before, after) {
  if (!commitId.test(before) || !commitId.test(after)) throw new Error('Expected full commit SHAs');
  git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', before, after);
  git('merge-base', '--is-ancestor', before, after);
}

function requireSameTree(left, right) {
  if (git('rev-parse', left + '^{tree}') !== git('rev-parse', right + '^{tree}')) {
    throw new Error('The squash changed the source tree. Review the task order.');
  }
}

function squashCandidate(before, devThrough, branch) {
  git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', before, devThrough);
  const devBefore = devCheckpoint(before) ?? before;
  if (devBefore === devThrough) throw new Error('No new dev commits after the last promotion');
  requireAncestor(devBefore, devThrough);
  requireSameTree(before, devBefore);
  const groups = taskGroups(devBefore, devThrough);

  const scratch = mkdtempSync(join(tmpdir(), 'agent-squash-'));
  const checkout = join(scratch, 'worktree');
  let added = false;
  try {
    git('worktree', 'add', '--quiet', '--detach', checkout, devThrough);
    added = true;
    const inWorktree = (...args) => git('-C', checkout, ...args);
    execFileSync('git', ['-C', checkout, '-c', 'rerere.enabled=false', 'rebase', '-i',
      '--autosquash', '--no-update-refs', '--no-autostash', '--no-rebase-merges', '--no-fork-point',
      '--force-rebase', '--gpg-sign', '--onto', before, devBefore], {
      env: { ...process.env, GIT_SEQUENCE_EDITOR: ':', GIT_EDITOR: ':' },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const squashed = linearCommits(before, 'HEAD', checkout);
    const actual = squashed.map(sha => {
      const { actor, task } = workerCommit(sha, checkout);
      return actor + '/' + task;
    });
    if (JSON.stringify(actual) !== JSON.stringify(groups)) throw new Error('Squash did not produce one commit per task');
    inWorktree('commit', '--amend', '--no-edit', '-S', '--trailer', 'Dev-Through: ' + devThrough);
    const candidate = inWorktree('rev-parse', 'HEAD');
    requireSameTree(candidate, devThrough);
    for (const sha of linearCommits(before, candidate)) requireSigner(sha, 'main');
    git('update-ref', 'refs/agent-batches/' + branch.slice('candidate/'.length), candidate);
    return { candidate, dev_before: devBefore, dev_through: devThrough };
  } finally {
    if (added) git('worktree', 'remove', '--force', checkout);
    rmSync(scratch, { recursive: true, force: true });
  }
}

function load(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

function stage(path, origin, branch, record, squash) {
  const ref = 'refs/heads/' + branch;
  const observed = heads(mainRef, devRef, ref);
  const observed_at_ms = Date.now();
  if (!record) {
    const before = observed[mainRef];
    const source = observed[devRef];
    if (!before || !source || before === source) throw new Error('Expected dev ahead of main');
    if (observed[ref]) throw new Error('Candidate branch already exists. Use a new batch name.');
    let selected;
    if (squash) {
      selected = squashCandidate(before, source, branch);
    } else {
      requireAncestor(before, source);
      selected = { candidate: source };
    }
    record = { origin, branch, before, ...selected, observed_at_ms };
    writeFileSync(path, JSON.stringify(record) + '\n', { flag: 'wx' });
  } else if (squash !== Boolean(record.dev_before)) {
    throw new Error('This batch was staged in a different mode');
  }

  if (observed[ref] !== record.candidate) {
    if (observed[ref]) throw new Error('Candidate branch moved. Use a new batch name.');
    git('push', '--force-with-lease=' + ref + ':', 'origin', record.candidate + ':' + ref);
  }
  return record;
}

function workflows(origin) {
  const { nameWithOwner, url } = JSON.parse(run('gh', 'repo', 'view', origin, '--json', 'nameWithOwner,url'));
  const repository = new URL(url).host + '/' + nameWithOwner;
  function list(workflow, candidate, event, limit, ...filters) {
    return JSON.parse(run('gh', 'run', 'list', '--repo', repository, '--workflow', workflow,
      '--commit', candidate, '--event', event, '--limit', limit, '--json',
      'headSha,headBranch,status,conclusion,createdAt,url,displayTitle,databaseId,attempt', ...filters));
  }

  return {
    latest(workflow, branch, candidate, event = 'push') {
      const [evidence] = list(workflow, candidate, event, '1', '--branch', branch);
      if (evidence && (evidence.headSha !== candidate || evidence.headBranch !== branch)) {
        throw new Error('Workflow run does not match the pinned candidate');
      }
      return evidence ?? null;
    },
    security(record, full) {
      if (!passed(full)) return null;
      const title = 'Security ' + full.databaseId + '.' + full.attempt + ' @ ' + record.candidate;
      return list('promotion_security.yml', record.before, 'workflow_run', '100').find(entry =>
        entry.headSha === record.before && entry.displayTitle === title) ?? null;
    },
  };
}

function passed(run) {
  return run?.status === 'completed' && run.conclusion === 'success';
}

function promote(outbox, batch, record, { latest, security }) {
  const { branch, before, candidate, observed_at_ms } = record;
  const devThrough = record.dev_through ?? candidate;
  const previous = readEvents(outbox).find(event => event.type === 'main_merged' && event.batch === batch &&
    event.before === before && event.through === candidate);
  if (previous) return previous;

  const full = latest('full.yml', branch, candidate);
  if (!passed(full)) {
    throw new Error('Full CI has not succeeded for ' + candidate + (full?.url ? ' ' + full.url : ''));
  }

  const ref = 'refs/heads/' + branch;
  const observed = heads(mainRef, devRef, ref);
  if (observed[ref] !== candidate) throw new Error('Candidate branch moved');
  if (observed[mainRef] !== before && observed[mainRef] !== candidate) {
    throw new Error('Main moved. Use a new batch name.');
  }
  const inspection = security(record, full);
  if (!passed(inspection)) {
    throw new Error('Promotion security has not succeeded for ' + candidate +
      (inspection?.url ? ' ' + inspection.url : ''));
  }
  if (!observed[devRef]) throw new Error('Expected a dev HEAD');
  requireAncestor(before, candidate);
  requireAncestor(devThrough, observed[devRef]);
  if (record.dev_before) {
    if (devCheckpoint(candidate) !== devThrough) throw new Error('Candidate dev checkpoint changed');
    requireSameTree(candidate, devThrough);
  }
  const fast = latest('fast.yml', 'dev', devThrough, 'workflow_dispatch');

  if (observed[mainRef] !== candidate) {
    git('push', '--force-with-lease=' + mainRef + ':' + before, 'origin', candidate + ':' + mainRef);
  }
  if (heads(mainRef)[mainRef] !== candidate) throw new Error('Could not confirm promoted main SHA');
  const confirmed = Date.now();
  const devStarted = Date.parse(fast?.createdAt);
  return publish(outbox, 'main', {
    type: 'main_merged', ref: mainRef, source_ref: devRef, batch, before, through: candidate,
    dev_through: devThrough,
    run_url: full.url, security_run_url: inspection.url, batch_to_main_ms: confirmed - observed_at_ms,
    dev_run_to_main_ms: devStarted <= confirmed ? confirmed - devStarted : undefined,
  });
}

function main() {
  const [command, batch, ...extra] = process.argv.slice(2);
  const { AGENT_ID: actor, AGENT_OUTBOX: outbox } = process.env;
  if (actor !== 'main') throw new Error('Only the main agent coordinates batches');
  if (!outbox || !isAbsolute(outbox)) throw new Error('Set AGENT_OUTBOX to the shared absolute directory');
  if (!['stage', 'stage-squash', 'status', 'promote'].includes(command) ||
      !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(batch ?? '') || extra.length) {
    throw new Error('Usage: agent_batch.mjs stage|stage-squash|status|promote BATCH');
  }

  const origin = git('remote', 'get-url', 'origin');
  const branch = 'candidate/' + batch;
  const directory = join(outbox, 'batches');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, batch + '.json');
  const record = load(path);
  if (record && (record.origin !== origin || record.branch !== branch)) {
    throw new Error('Batch belongs to a different origin or branch');
  }
  if (command === 'stage' || command === 'stage-squash') {
    return stage(path, origin, branch, record, command === 'stage-squash');
  }
  if (!record) throw new Error('Stage the batch first');

  const checks = workflows(origin);
  if (command === 'status') {
    const run = checks.latest('full.yml', branch, record.candidate);
    return { ...record, run, security: checks.security(record, run) };
  }
  return promote(outbox, batch, record, checks);
}

try {
  console.log(JSON.stringify(main()));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
