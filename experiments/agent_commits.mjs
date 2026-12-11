import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { validActor } from '../lib/outbox/local.mjs';
import { scanDevPush } from './dev_secrets.mjs';

function git(args, options) {
  return execFileSync('git', args, { encoding: 'utf8', ...options }).trimEnd();
}

function parseTrailers(message) {
  const trailers = new Map();
  for (const line of git(['interpret-trailers', '--parse'], { input: message }).split('\n')) {
    const separator = line.indexOf(':');
    if (separator < 0) continue;
    const key = line.slice(0, separator).toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (trailers.has(key)) trailers.get(key).push(value);
    else trailers.set(key, [value]);
  }
  return trailers;
}

function single(trailers, key) {
  const values = trailers.get(key);
  if (values?.length > 1) throw new Error('Duplicate ' + key + ' trailer');
  return values?.[0];
}

export function devCheckpoint(commit) {
  return single(parseTrailers(git(['show', '-s', '--format=%B', commit])), 'dev-through');
}

function workerMetadata(trailers) {
  const actor = single(trailers, 'agent-id');
  const task = single(trailers, 'task-id');
  if (!validActor(actor) || actor === 'main' || !validActor(task)) {
    throw new Error('Worker commits require one Agent-Id and one Task-Id');
  }
  return { actor, task };
}

export function requireSigner(commit, actor, cwd) {
  const config = spawnSync('git', ['config', '--get', 'agent-signers.' + actor + '.fingerprint'],
    { cwd, encoding: 'utf8' });
  const expected = config.stdout?.trim();
  if (config.status !== 0 || !expected) {
    throw new Error('Configure the trusted fingerprint for ' + actor + ' in agent-signers.' + actor + '.fingerprint');
  }
  const [status, fingerprint] = git(['show', '-s', '--format=%G?%x00%GF', commit], { cwd }).split('\0');
  if (status !== 'G' || fingerprint !== expected) {
    throw new Error('Invalid signature or wrong signing key for ' + actor + ' on ' + commit);
  }
}

export function linearCommits(base, head, cwd) {
  const range = base + '..' + head;
  if (git(['rev-list', '--min-parents=2', range], { cwd })) {
    throw new Error('Agent commit ranges must be linear');
  }
  const result = git(['rev-list', '--reverse', range], { cwd });
  return result ? result.split('\n') : [];
}

export function workerCommit(revision, cwd) {
  const message = git(['show', '-s', '--format=%B', revision], { cwd });
  const trailers = parseTrailers(message);
  if (trailers.has('dev-through')) throw new Error('Dev-Through is reserved for the orchestrator');
  return { ...workerMetadata(trailers), subject: git(['show', '-s', '--format=%s', revision], { cwd }) };
}

function checkMarker(subject) {
  if (/^(?:squash|amend)!\s/.test(subject)) {
    throw new Error('Use git commit --fixup=<task-anchor> for a task follow-up');
  }
}

export function taskGroups(base, head) {
  const groups = new Map();
  const subjects = new Set();
  for (const revision of linearCommits(base, head)) {
    const commit = workerCommit(revision);
    requireSigner(revision, commit.actor);
    const { actor, task, subject } = commit;
    const group = actor + '/' + task;
    checkMarker(subject);
    if (subject.startsWith('fixup! ')) {
      if (!groups.has(group) || subject !== 'fixup! ' + groups.get(group)) {
        throw new Error('Fixup for ' + group + ' must target its anchor in this batch');
      }
    } else {
      if (!subject || groups.has(group) || subjects.has(subject)) {
        throw new Error('Each task needs one anchor with a unique subject: ' + group);
      }
      groups.set(group, subject);
      subjects.add(subject);
    }
  }
  return [...groups.keys()];
}

function addWorkerTrailers(path, actor, task) {
  if (!validActor(task)) throw new Error('Set AGENT_TASK to a task ID before committing');
  const message = readFileSync(path, 'utf8');
  checkMarker(message.split('\n')[0]);
  const trailers = parseTrailers(message);
  if (trailers.has('dev-through')) throw new Error('Dev-Through is reserved for the orchestrator');
  const args = [];
  for (const [key, expected] of [['Agent-Id', actor], ['Task-Id', task]]) {
    const current = single(trailers, key.toLowerCase());
    if (current === undefined) args.push('--trailer', key + ': ' + expected);
    else if (current !== expected) throw new Error(key + ' must match the current agent task');
  }
  if (args.length) git(['interpret-trailers', '--in-place', ...args, '--', path]);
}

function checkPush(actor) {
  for (const line of readFileSync(0, 'utf8').trim().split('\n')) {
    const [, head, ref, base] = line.split(' ');
    if (!ref) continue;
    if (actor && (ref === 'refs/heads/main' || /^refs\/heads\/(?:candidate|release)\//.test(ref))) {
      throw new Error('Workers publish changes to dev. The main agent owns ' + ref);
    }
    if (ref !== 'refs/heads/dev') continue;
    if (actor) {
      if (/^0+$/.test(base) || /^0+$/.test(head)) throw new Error('Workers update an existing dev branch');
      git(['merge-base', '--is-ancestor', base, head]);
      for (const revision of linearCommits(base, head)) {
        const commit = workerCommit(revision);
        checkMarker(commit.subject);
        if (commit.actor !== actor) throw new Error('Agent-Id must match the pushing worker on ' + revision);
        requireSigner(revision, actor);
      }
    }
    if (!/^0+$/.test(head)) scanDevPush(base, head);
  }
}

export function commitHook(command, args, env) {
  const { AGENT_ID: actor, AGENT_TASK: task } = env;
  const worker = actor && actor !== 'main' ? actor : null;
  if (worker && !validActor(worker)) throw new Error('Invalid AGENT_ID');
  if (command === 'commit-msg') {
    if (worker) addWorkerTrailers(args[0], worker, task);
  } else if (command === 'pre-push') checkPush(worker);
  else if (command === 'scan-dev') scanDevPush(args[0], args[1]);
  else throw new Error('Unknown Git hook');
}
