import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { watch } from 'node:fs';
import { constants } from 'node:os';
import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAgentOutbox, validActor } from './events.mjs';

const defaultTimeout = 15 * 60_000;
const durationUnits = { s: 1_000, m: 60_000, h: 3_600_000 };

function idleTimeout(value) {
  const match = /^([1-9]\d*)([smh])$/.exec(value);
  const milliseconds = match && Number(match[1]) * durationUnits[match[2]];
  if (!Number.isSafeInteger(milliseconds)) throw new Error('Use a positive timeout such as 15m');
  return milliseconds;
}

function validScope(path) {
  if (typeof path !== 'string') return false;
  const parts = path.replace(/\/$/, '').split('/');
  return !path.includes('\\') && parts.every(part => part && part !== '.' && part !== '..');
}

function contains(scope, path) {
  return scope.endsWith('/') ? path.startsWith(scope) : scope === path;
}

function declaredPaths(event) {
  const { paths } = event;
  return Array.isArray(paths) && paths.length && paths.every(validScope) ? paths : undefined;
}

function activeScopes(outbox) {
  const claims = new Map();
  const { events, as_of_ms } = outbox.snapshot();
  for (const event of events) {
    const claim = claims.get(event.actor);
    const timestamp = event.published_at_ms;
    switch (event.type) {
      case 'scope_declared': {
        const paths = declaredPaths(event);
        const timeout = event.idle_timeout_ms ?? defaultTimeout;
        if (!paths || !Number.isSafeInteger(timeout) || timeout <= 0) break;
        claims.set(event.actor, {
          id: event.id, paths, timeout, lastActivity: timestamp,
        });
        break;
      }
      case 'scope_activity':
        if (claim && claim.id === event.declaration_id && timestamp >= claim.lastActivity &&
            timestamp - claim.lastActivity < claim.timeout) claim.lastActivity = timestamp;
        break;
      case 'scope_released':
        claims.delete(event.actor);
        break;
    }
  }
  for (const [actor, claim] of claims) {
    if (as_of_ms - claim.lastActivity >= claim.timeout) claims.delete(actor);
  }
  return claims;
}

function recordActivity(outbox, actor, claim, source) {
  outbox.publish(actor, { type: 'scope_activity', declaration_id: claim.id, source });
}

function checkCommit(outbox, actor) {
  const staged = execFileSync('git', ['diff', '--cached', '--name-only', '--no-renames', '-z'],
    { encoding: 'utf8' }).split('\0').filter(Boolean);
  if (staged.length === 0) return;

  const claims = activeScopes(outbox);
  const ownClaim = claims.get(actor);
  const own = ownClaim?.paths;
  if (!own) {
    console.error(`scope warning: ${actor} has no active scope declaration`);
  } else {
    if (staged.some(path => own.some(scope => contains(scope, path)))) {
      recordActivity(outbox, actor, ownClaim, 'commit');
    }
    for (const path of staged) {
      if (!own.some(scope => contains(scope, path))) {
        console.error(`scope warning: ${JSON.stringify(path)} is outside ${actor}'s declared scope`);
      }
    }
  }

  for (const [owner, { paths: scopes }] of claims) {
    if (owner === actor) continue;
    const touched = staged.filter(path => scopes.some(scope => contains(scope, path)));
    if (touched.length) {
      console.error(`scope warning: ${owner} claims staged paths ${JSON.stringify(touched)}`);
      continue;
    }
    const overlaps = own?.filter(scope => scopes.some(peer => contains(peer, scope) || contains(scope, peer)));
    if (overlaps?.length) {
      console.error(`scope warning: ${owner} overlaps declared scope ${JSON.stringify(overlaps)}`);
    }
  }
}

function reportError(error) {
  console.error(error.message);
  process.exitCode ||= 1;
}

function subscribe(outbox, actor, args, onError = reportError) {
  const watchers = [];
  let paths;
  function close() {
    for (const watcher of watchers) watcher.close();
  }
  function stop(error) {
    close();
    onError(error);
  }

  try {
    if (args.length === 1 && args[0] === '--worktree' && validActor(actor) && actor !== 'main') {
      const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trimEnd();
      paths = activeScopes(outbox).get(actor)?.paths;
      watchers.push(watch(root, { recursive: true }, (_, filename) => {
        if (!filename) return;
        const path = filename.split(sep).join('/');
        if (path === '.git' || path.startsWith('.git/')) return;
        if (!paths?.some(scope => contains(scope, path))) return;
        try {
          const claim = activeScopes(outbox).get(actor);
          if (claim?.paths.some(scope => contains(scope, path))) {
            recordActivity(outbox, actor, claim, 'worktree');
          }
        } catch (error) {
          stop(error);
        }
      }));
    } else if (args.length) {
      throw new Error('Usage: watch [--worktree (with a worker AGENT_ID)]');
    }
    watchers.push(outbox.watch(event => {
      if (event.actor === actor) {
        if (event.type === 'scope_declared') paths = declaredPaths(event) ?? paths;
        if (event.type === 'scope_released') paths = undefined;
      }
      if (event.type !== 'scope_activity') console.log(JSON.stringify(event));
    }));
    for (const watcher of watchers) watcher.on('error', stop);
  } catch (error) {
    close();
    throw error;
  }
  return close;
}

function declare(outbox, actor, args) {
  const timeout = args[0] === '--timeout' ? idleTimeout(args.splice(0, 2)[1]) : defaultTimeout;
  if (actor === 'main' || !args.length || !args.every(validScope)) {
    throw new Error('Workers declare repository-relative files or directories ending in /');
  }
  outbox.publish(actor, { type: 'scope_declared', paths: [...new Set(args)], idle_timeout_ms: timeout });
}

async function startWorker([destination, actor, task, ...args], env) {
  const separator = args.indexOf('--');
  if (!destination || !validActor(actor) || actor === 'main' || !validActor(task) ||
      separator < 1 || !args[separator + 1]) {
    throw new Error('Usage: npm run worker -- SSH_ALIAS ACTOR TASK [--timeout 15m] PATH... -- COMMAND [ARG ...]');
  }
  const index = Number(env.GIT_CONFIG_COUNT ?? 0);
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('Invalid GIT_CONFIG_COUNT');
  const workerEnv = {
    ...env, AGENT_OUTBOX_SSH: destination, AGENT_ID: actor, AGENT_TASK: task,
    GIT_CONFIG_COUNT: String(index + 1),
    ['GIT_CONFIG_KEY_' + index]: 'core.hooksPath',
    ['GIT_CONFIG_VALUE_' + index]: fileURLToPath(new URL('../.githooks', import.meta.url)),
  };
  const outbox = openAgentOutbox(workerEnv);
  declare(outbox, actor, args.slice(0, separator));
  let close;
  let child;
  let watchFailure;
  const relaySignal = signal => child?.kill(signal);
  process.on('SIGINT', relaySignal);
  process.on('SIGTERM', relaySignal);
  try {
    close = subscribe(outbox, actor, ['--worktree'], error => {
      watchFailure = error;
      relaySignal('SIGTERM');
    });
    const [command, ...commandArgs] = args.slice(separator + 1);
    child = spawn(command, commandArgs, { env: workerEnv, stdio: 'inherit' });
    const [status, signal] = await once(child, 'exit');
    if (watchFailure) throw watchFailure;
    process.exitCode = status ?? (128 + constants.signals[signal]);
  } finally {
    process.off('SIGINT', relaySignal);
    process.off('SIGTERM', relaySignal);
    close?.();
    try {
      outbox.publish(actor, { type: 'scope_released' });
    } catch (error) {
      reportError(error);
    }
  }
}

function run([command, ...args], env) {
  if (command === 'worker') return startWorker(args, env);
  const { AGENT_ID: actor } = env;
  const outbox = openAgentOutbox(env);
  if (command === 'watch') {
    subscribe(outbox, actor, args);
    return;
  }

  if (!validActor(actor)) throw new Error('Set AGENT_ID to your agent name');
  switch (command) {
    case 'declare':
      declare(outbox, actor, args);
      break;
    case 'activity': {
      const claim = activeScopes(outbox).get(actor);
      if (args.length || !claim) throw new Error('Activity requires an active scope. Declare it again if expired.');
      recordActivity(outbox, actor, claim, 'manual');
      break;
    }
    case 'release':
      if (actor === 'main' || args.length) throw new Error('Workers release their own scope');
      outbox.publish(actor, { type: 'scope_released' });
      break;
    case 'check-commit':
      if (actor !== 'main') checkCommit(outbox, actor);
      break;
    case 'repair': {
      const [target, sha, reason, run_url] = args;
      if (actor !== 'main') throw new Error('Only main can request a repair');
      if (args.length > 4 || !validActor(target) || target === 'main' ||
          !/^[a-f0-9]{40}$/.test(sha ?? '') || !reason?.trim()) {
        throw new Error('Usage: repair WORKER CANDIDATE_SHA REASON [CI_RUN_URL]');
      }
      outbox.publish(actor, { type: 'repair_requested', target, sha, reason, run_url });
      break;
    }
    default:
      throw new Error('Usage: agent_events.mjs worker ... | declare [--timeout 15m] PATH... | activity | release | watch | check-commit | repair ...');
  }
}

try {
  await run(process.argv.slice(2), process.env);
} catch (error) {
  reportError(error);
}
