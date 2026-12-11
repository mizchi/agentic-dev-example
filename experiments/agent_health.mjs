import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { passed, workflows } from './github_runs.mjs';

const minute = 60_000;
const hour = 60 * minute;
const branches = ['dev', 'main'];
const failedConclusions = new Set(['failure', 'timed_out', 'startup_failure']);

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', timeout: 20_000 }).trimEnd();
}

function remoteHeads() {
  const lines = git('ls-remote', 'origin', 'refs/heads/dev', 'refs/heads/main').split('\n');
  const heads = Object.fromEntries(lines.filter(Boolean).map(line => {
    const [sha, ref] = line.split('\t');
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected a full branch SHA');
    return [ref.slice('refs/heads/'.length), sha];
  }));
  if (!heads.main) throw new Error('Expected a main branch');
  return heads;
}

function branchState(sha, checks) {
  if (!sha) return null;
  const failing = checks.some(run => run?.status === 'completed' && failedConclusions.has(run.conclusion));
  const state = failing ? 'failing' : checks.every(passed) ? 'passing' : 'unchecked';
  return { sha, state, checks: checks.filter(Boolean).map(run => run.url) };
}

function observe(path, origin) {
  const heads = remoteHeads();
  const checks = workflows(origin);
  const devSecrets = heads.dev ? checks.latest('dev_secrets.yml', 'dev', heads.dev) : null;
  const fast = heads.dev ? checks.latest('fast.yml', 'dev', heads.dev, 'workflow_dispatch') : null;
  const full = checks.latest('full.yml', 'main', heads.main);
  const security = checks.security({ before: heads.main, candidate: heads.main }, full);
  const confirmed = remoteHeads();
  if (branches.some(branch => confirmed[branch] !== heads[branch])) {
    throw new Error('A branch moved during collection. Try another observation.');
  }
  const sample = {
    origin, observed_at_ms: Date.now(),
    dev: branchState(heads.dev, [devSecrets, fast]),
    main: branchState(heads.main, [full, security]),
  };
  appendFileSync(path, JSON.stringify(sample) + '\n');
  return sample;
}

function readSamples(path, origin) {
  try {
    const contents = readFileSync(path, 'utf8');
    const complete = contents.slice(0, contents.lastIndexOf('\n') + 1).trimEnd();
    return complete ? complete.split('\n').map(line => JSON.parse(line))
      .filter(sample => sample.origin === origin)
      .sort((a, b) => a.observed_at_ms - b.observed_at_ms) : [];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

function summarize(samples, branch, start, end, maxGap) {
  const time = { passing_ms: 0, failing_ms: 0, unchecked_ms: 0, unobserved_ms: end - start };
  let incident;
  let recovered = 0;
  let longest = null;
  let lastPassing = null;
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index];
    const at = sample.observed_at_ms;
    if (at > end) break;
    const result = sample[branch];
    if (!result) continue;

    const until = Math.min(end, at + maxGap, samples[index + 1]?.observed_at_ms ?? end);
    const duration = Math.max(0, until - Math.max(start, at));
    time[result.state + '_ms'] += duration;
    time.unobserved_ms -= duration;

    if (result.state === 'failing' && incident === undefined) incident = at;
    if (result.state === 'passing') {
      lastPassing = result.sha;
      if (incident !== undefined && at >= start) {
        recovered++;
        longest = Math.max(longest ?? 0, at - incident);
      }
      incident = undefined;
    }
  }
  return {
    ...time, recovered_incidents: recovered, longest_recovery_ms: longest,
    open_recovery_ms: incident === undefined ? null : end - incident,
    last_passing_sha: lastPassing,
  };
}

function positive(value, fallback) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > 2_147_483) {
    throw new Error('Expected a positive duration');
  }
  return number;
}

async function main() {
  const [command, first, second, ...extra] = process.argv.slice(2);
  const outbox = process.env.AGENT_OUTBOX;
  if (!outbox || !isAbsolute(outbox)) throw new Error('Set AGENT_OUTBOX to the shared absolute directory');
  const origin = git('remote', 'get-url', 'origin');
  const path = join(outbox, 'health.jsonl');
  if (command === 'observe' && first === undefined) return observe(path, origin);
  if (command === 'report' && !extra.length) {
    const end = Date.now();
    const start = end - positive(first, 24) * hour;
    const maxGap = positive(second, 120) * 1_000;
    const samples = readSamples(path, origin);
    return {
      from: new Date(start).toISOString(), to: new Date(end).toISOString(),
      ...Object.fromEntries(branches.map(branch => [branch, summarize(samples, branch, start, end, maxGap)])),
    };
  }
  if (command === 'watch' && second === undefined) {
    const interval = positive(first, 60) * 1_000;
    while (true) {
      try {
        console.log(JSON.stringify(observe(path, origin)));
      } catch (error) {
        console.error(error.message);
      }
      await delay(interval);
    }
  }
  throw new Error('Usage: agent_health.mjs observe | watch [seconds] | report [hours] [max-gap-seconds]');
}

try {
  console.log(JSON.stringify(await main()));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
