import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { publish, readEvents, validActor, watchEvents } from './events.mjs';

function validScope(path) {
  const parts = path.replace(/\/$/, '').split('/');
  return !path.includes('\\') && parts.every(part => part && part !== '.' && part !== '..');
}

function contains(scope, path) {
  return scope.endsWith('/') ? path.startsWith(scope) : scope === path;
}

function checkCommit(outbox, actor) {
  const staged = execFileSync('git', ['diff', '--cached', '--name-only', '--no-renames', '-z'],
    { encoding: 'utf8' }).split('\0').filter(Boolean);
  if (staged.length === 0) return;

  const claims = new Map();
  for (const event of readEvents(outbox)) {
    if (event.type === 'scope_declared') claims.set(event.actor, event.paths);
    if (event.type === 'scope_released') claims.delete(event.actor);
  }

  const own = claims.get(actor);
  if (!own) {
    console.error(`scope warning: ${actor} has no active scope declaration`);
  } else {
    for (const path of staged) {
      if (!own.some(scope => contains(scope, path))) {
        console.error(`scope warning: ${JSON.stringify(path)} is outside ${actor}'s declared scope`);
      }
    }
  }

  for (const [owner, scopes] of claims) {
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

function run([command, ...args], { AGENT_OUTBOX: outbox, AGENT_ID: actor }) {
  if (!outbox || !isAbsolute(outbox)) throw new Error('Set AGENT_OUTBOX to the shared absolute directory');
  if (command === 'watch') {
    const watcher = watchEvents(outbox, event => console.log(JSON.stringify(event)));
    watcher.on('error', error => {
      console.error(error.message);
      process.exitCode = 1;
      watcher.close();
    });
    return;
  }

  if (!validActor(actor)) throw new Error('Set AGENT_ID to your agent name');
  switch (command) {
    case 'declare':
      if (actor === 'main' || !args.length || !args.every(validScope)) {
        throw new Error('Workers declare repository-relative files or directories ending in /');
      }
      publish(outbox, actor, { type: 'scope_declared', paths: [...new Set(args)] });
      break;
    case 'release':
      if (actor === 'main' || args.length) throw new Error('Workers release their own scope');
      publish(outbox, actor, { type: 'scope_released' });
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
      publish(outbox, actor, { type: 'repair_requested', target, sha, reason, run_url });
      break;
    }
    default:
      throw new Error('Usage: agent_events.mjs declare PATH... | release | watch | check-commit | repair ...');
  }
}

try {
  run(process.argv.slice(2), process.env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
