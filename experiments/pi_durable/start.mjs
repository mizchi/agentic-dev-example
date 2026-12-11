import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function install() {
  const directory = new URL('.', import.meta.url);
  const lock = readFileSync(new URL('package-lock.json', directory));
  const digest = createHash('sha256').update(lock).digest('hex');
  const stamp = new URL('node_modules/.outbox-pi-lock', directory);
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === digest) return;
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', fileURLToPath(directory)],
    { stdio: 'inherit' });
  writeFileSync(stamp, digest);
}

const [destination, actor = 'pi-worker', ...args] = process.argv.slice(2);
if (destination === '--install' && process.argv.length === 3) {
  install();
} else {
  if (!destination || destination.startsWith('-') || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(actor) ||
      actor === 'main' || (args.length && (args.length !== 1 || args[0] !== '--wait-for-crash'))) {
    throw new Error('Usage: npm run pi-worker -- SSH_ALIAS [ACTOR]');
  }
  install();
  const state = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  const database = process.env.PI_DURABLE_DB || join(state, 'agentic-dev-example', actor + '.sqlite');
  mkdirSync(dirname(database), { recursive: true });
  Object.assign(process.env, { AGENT_OUTBOX_SSH: destination, AGENT_ID: actor, PI_DURABLE_DB: database });
  await import('./worker.mjs');
}
