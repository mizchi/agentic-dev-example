import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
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
  git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', before, after);
  git('merge-base', '--is-ancestor', before, after);
}

function load(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

function stage(path, origin, branch, record) {
  const ref = 'refs/heads/' + branch;
  const observed = heads(mainRef, devRef, ref);
  const observed_at_ms = Date.now();
  if (!record) {
    const before = observed[mainRef];
    const candidate = observed[devRef];
    if (!before || !candidate || before === candidate) throw new Error('Expected dev ahead of main');
    if (observed[ref]) throw new Error('Candidate branch already exists. Use a new batch name.');
    requireAncestor(before, candidate);
    record = { origin, branch, before, candidate, observed_at_ms };
    writeFileSync(path, JSON.stringify(record) + '\n', { flag: 'wx' });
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
  return function latest(workflow, branch, candidate) {
    const [evidence] = JSON.parse(run('gh', 'run', 'list', '--repo', repository, '--workflow', workflow,
      '--branch', branch, '--commit', candidate, '--event', 'push', '--limit', '1', '--json',
      'headSha,headBranch,status,conclusion,createdAt,url'));
    if (evidence && (evidence.headSha !== candidate || evidence.headBranch !== branch)) {
      throw new Error('Workflow run does not match the pinned candidate');
    }
    return evidence ?? null;
  };
}

function promote(outbox, batch, record, latest) {
  const { branch, before, candidate, observed_at_ms } = record;
  const previous = readEvents(outbox).find(event => event.type === 'main_merged' && event.batch === batch &&
    event.before === before && event.through === candidate);
  if (previous) return previous;

  const full = latest('full.yml', branch, candidate);
  if (full?.status !== 'completed' || full.conclusion !== 'success') {
    throw new Error('Full CI has not succeeded for ' + candidate + (full?.url ? ' ' + full.url : ''));
  }

  const ref = 'refs/heads/' + branch;
  const observed = heads(mainRef, devRef, ref);
  if (observed[ref] !== candidate) throw new Error('Candidate branch moved');
  if (observed[mainRef] !== before && observed[mainRef] !== candidate) {
    throw new Error('Main moved. Use a new batch name.');
  }
  if (!observed[devRef]) throw new Error('Expected a dev HEAD');
  requireAncestor(before, candidate);
  requireAncestor(candidate, observed[devRef]);
  const fast = latest('fast.yml', 'dev', candidate);

  if (observed[mainRef] !== candidate) {
    git('push', '--force-with-lease=' + mainRef + ':' + before, 'origin', candidate + ':' + mainRef);
  }
  if (heads(mainRef)[mainRef] !== candidate) throw new Error('Could not confirm promoted main SHA');
  const confirmed = Date.now();
  const devStarted = Date.parse(fast?.createdAt);
  return publish(outbox, 'main', {
    type: 'main_merged', ref: mainRef, source_ref: devRef, batch, before, through: candidate,
    run_url: full.url, batch_to_main_ms: confirmed - observed_at_ms,
    dev_run_to_main_ms: devStarted <= confirmed ? confirmed - devStarted : undefined,
  });
}

function main() {
  const [command, batch, ...extra] = process.argv.slice(2);
  const { AGENT_ID: actor, AGENT_OUTBOX: outbox } = process.env;
  if (actor !== 'main') throw new Error('Only the main agent coordinates batches');
  if (!outbox || !isAbsolute(outbox)) throw new Error('Set AGENT_OUTBOX to the shared absolute directory');
  if (!['stage', 'status', 'promote'].includes(command) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(batch ?? '') ||
      extra.length) throw new Error('Usage: agent_batch.mjs stage|status|promote BATCH');

  const origin = git('remote', 'get-url', 'origin');
  const branch = 'candidate/' + batch;
  const directory = join(outbox, 'batches');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, batch + '.json');
  const record = load(path);
  if (record && (record.origin !== origin || record.branch !== branch)) {
    throw new Error('Batch belongs to a different origin or branch');
  }
  if (command === 'stage') return stage(path, origin, branch, record);
  if (!record) throw new Error('Stage the batch first');

  const latest = workflows(origin);
  if (command === 'status') return { ...record, run: latest('full.yml', branch, record.candidate) };
  return promote(outbox, batch, record, latest);
}

try {
  console.log(JSON.stringify(main()));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
