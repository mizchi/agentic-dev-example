import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const client = fileURLToPath(new URL('../../experiments/agent_events.mjs', import.meta.url));
const hooks = fileURLToPath(new URL('../../.githooks', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'agent-events-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outbox = join(root, 'outbox');
  const worktree = join(root, 'repo');
  mkdirSync(outbox);
  mkdirSync(worktree);

  function options(actor) {
    return { cwd: worktree, env: { ...process.env, AGENT_OUTBOX: outbox, AGENT_ID: actor } };
  }

  function run(command, args, actor) {
    const result = spawnSync(command, args, { ...options(actor), encoding: 'utf8' });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return result;
  }

  return {
    worktree,
    git: (args, actor = 'formatter') => run('git', args, actor),
    event: (actor, ...args) => run(process.execPath, [client, ...args], actor),
    subscriber() {
      const child = spawn(process.execPath, [client, 'watch'], options('formatter'));
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      t.after(() => child.kill());
      return async () => {
        const { value, done } = await lines.next();
        assert.equal(done, false);
        return JSON.parse(value);
      };
    },
  };
}

test('warns at commit time about staged peer paths and overlapping declarations', t => {
  const { worktree, git, event } = fixture(t);
  git(['init', '-q']);
  git(['config', 'user.name', 'Hook test']);
  git(['config', 'user.email', 'hook@example.test']);
  git(['config', 'core.hooksPath', hooks]);
  cpSync(fileURLToPath(new URL('../../experiments', import.meta.url)),
    join(worktree, 'experiments'), { recursive: true });

  event('formatter', 'declare', 'src/', 'docs/');
  event('renderer', 'declare', 'src/peer file.mjs');
  event('writer', 'declare', 'docs/nested/');

  mkdirSync(join(worktree, 'src'));
  writeFileSync(join(worktree, 'src', 'peer file.mjs'), 'export const first = 1;\n');
  writeFileSync(join(worktree, 'outside.mjs'), 'export const outside = 0;\n');
  git(['add', 'src/peer file.mjs', 'outside.mjs']);

  const commit = git(['commit', '-qm', 'test: a staged overlap']).stderr;
  assert.match(commit, /renderer claims staged paths \["src\/peer file\.mjs"\]/);
  assert.match(commit, /writer overlaps declared scope \["docs\/"\]/);
  assert.match(commit, /"outside\.mjs" is outside formatter's declared scope/);
  assert.equal(git(['rev-list', '--count', 'HEAD']).stdout.trim(), '1');

  event('renderer', 'release');
  event('writer', 'declare', 'docs-other/');
  writeFileSync(join(worktree, 'src', 'peer file.mjs'), 'export const first = 2;\n');
  git(['add', 'src/peer file.mjs']);
  assert.equal(git(['commit', '-qm', 'test: a released scope']).stderr, '');
});

test('delivers a scope and a targeted repair request to both outbox subscribers',
  { timeout: 10_000 }, async t => {
    const { event, subscriber } = fixture(t);
    const subscribers = [subscriber(), subscriber()];
    event('formatter', 'declare', 'src/format.mjs');
    const declarations = await Promise.all(subscribers.map(next => next()));
    assert.equal(declarations[0].type, 'scope_declared');
    assert.deepEqual(declarations[0].paths, ['src/format.mjs']);
    assert.deepEqual(declarations[1], declarations[0]);

    const sha = 'a'.repeat(40);
    event('main', 'repair', 'formatter', sha, 'Combined options failed', 'https://example.test/run/1');
    for (const repair of await Promise.all(subscribers.map(next => next()))) {
      assert.equal(repair.type, 'repair_requested');
      assert.equal(repair.actor, 'main');
      assert.equal(repair.target, 'formatter');
      assert.equal(repair.sha, sha);
      assert.equal(repair.reason, 'Combined options failed');
      assert.equal(repair.run_url, 'https://example.test/run/1');
    }
  });
