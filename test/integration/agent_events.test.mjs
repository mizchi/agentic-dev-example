import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const client = fileURLToPath(new URL('../../experiments/agent_events.mjs', import.meta.url));
const hooks = fileURLToPath(new URL('../../.githooks', import.meta.url));
const binary = process.env.OUTBOX_BIN || 'outbox';

function fixture(t, remote = false) {
  const root = mkdtempSync(join(tmpdir(), 'agent-events-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outbox = join(root, 'outbox');
  const worktree = join(root, 'repo');
  mkdirSync(outbox);
  mkdirSync(worktree);
  if (remote) {
    writeFileSync(join(root, 'ssh'), `#!/bin/sh
exec "$OUTBOX_TEST_BIN" serve "$OUTBOX_TEST_DIRECTORY" formatter scope_declared scope_activity scope_released
`, { mode: 0o700 });
  }

  function options(actor) {
    const env = { ...process.env, AGENT_OUTBOX: outbox, AGENT_ID: actor, AGENT_TASK: 'scope_check' };
    delete env.AGENT_OUTBOX_SSH;
    if (remote && actor === 'formatter') {
      delete env.AGENT_OUTBOX;
      Object.assign(env, {
        AGENT_OUTBOX_SSH: 'outbox.test',
        OUTBOX_TEST_BIN: binary,
        OUTBOX_TEST_DIRECTORY: outbox,
        PATH: root + ':' + process.env.PATH,
      });
    }
    return { cwd: worktree, env };
  }

  function run(command, args, actor) {
    const result = spawnSync(command, args, { ...options(actor), encoding: 'utf8' });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return result;
  }

  return {
    outbox,
    worktree,
    options,
    git: (args, actor = 'formatter') => run('git', args, actor),
    event: (actor, ...args) => run(process.execPath, [client, ...args], actor),
    subscriber(...args) {
      const child = spawn(process.execPath, [client, 'watch', ...args], options('formatter'));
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

test('one worker command declares scope, runs the agent with hooks, and releases on exit', t => {
  const { outbox, git, options, worktree } = fixture(t, true);
  git(['init', '-q']);
  cpSync(fileURLToPath(new URL('../../package.json', import.meta.url)), join(worktree, 'package.json'));
  cpSync(fileURLToPath(new URL('../../experiments', import.meta.url)),
    join(worktree, 'experiments'), { recursive: true, filter: path => basename(path) !== 'node_modules' });
  writeFileSync(join(worktree, 'shared.mjs'), 'export const value = 1;\n');
  const result = spawnSync('npm', [
    '--silent', 'run', 'worker', '--', 'outbox.test', 'formatter', 'parse_fix', 'shared.mjs', '--',
    process.execPath, '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { execFileSync } from 'node:child_process';
      assert.equal(process.env.AGENT_ID, 'formatter');
      assert.equal(process.env.AGENT_TASK, 'parse_fix');
      const hooks = execFileSync('git', ['config', '--get', 'core.hooksPath'], { encoding: 'utf8' });
      assert.match(hooks, /\\.githooks/);
      process.exitCode = 7;
    `,
  ], { ...options('formatter'), encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 7, result.error?.message ?? result.stderr);
  const lines = readFileSync(join(outbox, 'agent-formatter.jsonl'), 'utf8').trimEnd().split('\n');
  const events = lines.map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.type), ['scope_declared', 'scope_released']);
  assert.deepEqual(events[0].paths, ['shared.mjs']);
});

test('warns at commit time about staged peer paths and overlapping declarations', t => {
  const { worktree, git, event } = fixture(t);
  git(['init', '-q']);
  git(['config', 'user.name', 'Hook test']);
  git(['config', 'user.email', 'hook@example.test']);
  git(['config', 'core.hooksPath', hooks]);
  cpSync(fileURLToPath(new URL('../../experiments', import.meta.url)),
    join(worktree, 'experiments'), { recursive: true, filter: path => basename(path) !== 'node_modules' });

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

test('uses a remote outbox for replay, live notices, and staged overlap checks',
  { timeout: 10_000 }, async t => {
    const { outbox, event, git, worktree, subscriber } = fixture(t, true);
    git(['init', '-q']);
    writeFileSync(join(worktree, 'shared.mjs'), 'export const value = 1;\n');
    git(['add', 'shared.mjs']);
    event('peer', 'declare', 'shared.mjs');
    event('formatter', 'declare', 'shared.mjs');

    const nextNotice = subscriber('--worktree');
    const declarations = [await nextNotice(), await nextNotice()];
    assert.deepEqual(declarations.map(item => item.actor).sort(), ['formatter', 'peer']);

    writeFileSync(join(worktree, 'shared.mjs'), 'export const value = 2;\n');
    const journal = join(outbox, 'agent-formatter.jsonl');
    while (!readFileSync(journal, 'utf8').includes('"source":"worktree"')) {
      await delay(30, undefined, { signal: t.signal });
    }
    assert.match(event('formatter', 'check-commit').stderr, /peer claims staged paths/);

    event('main', 'repair', 'formatter', 'a'.repeat(40), 'Run the regression');
    assert.equal((await nextNotice()).type, 'repair_requested');
    event('formatter', 'release');
    assert.equal((await nextNotice()).type, 'scope_released');
  });

test('the outbox server binds the actor and permitted event types to the key configuration', t => {
  const { outbox } = fixture(t);
  function request(body) {
    return spawnSync(binary, ['serve', outbox, 'builder', 'build_finished'], {
      input: JSON.stringify(body) + '\n', encoding: 'utf8',
    });
  }

  for (const [actor, type] of [['main', 'build_finished'], ['builder', 'main_merged']]) {
    const rejected = request({ op: 'publish', actor, details: { type } });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /cannot publish this actor or event type/);
  }
  assert.deepEqual(JSON.parse(request({ op: 'snapshot' }).stdout).events, []);

  const accepted = request({ op: 'publish', actor: 'builder', details: {
    type: 'build_finished', actor: 'main', id: 'custom-id', published_at_ms: 0, result: 'passed',
  } });
  assert.equal(accepted.status, 0, accepted.stderr);
  const entry = JSON.parse(accepted.stdout);
  assert.equal(entry.actor, 'builder');
  assert.equal(entry.result, 'passed');
  assert.notEqual(entry.id, 'custom-id');
  assert.ok(entry.published_at_ms > 0);
  assert.deepEqual(JSON.parse(request({ op: 'snapshot' }).stdout).events, [entry]);
});

test('delivers a scope and a targeted repair request to both outbox subscribers',
  { timeout: 10_000 }, async t => {
    const { event, subscriber } = fixture(t);
    const subscribers = [subscriber(), subscriber()];
    event('formatter', 'declare', 'src/format.mjs');
    const declarations = await Promise.all(subscribers.map(next => next()));
    assert.equal(declarations[0].type, 'scope_declared');
    assert.deepEqual(declarations[0].paths, ['src/format.mjs']);
    assert.equal(declarations[0].idle_timeout_ms, 15 * 60_000);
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

test('expires an inactive scope, renews activity within the timeout, and ignores late activity', t => {
  const { outbox, worktree, git, event } = fixture(t);
  git(['init', '-q']);
  writeFileSync(join(worktree, 'greeting.mjs'), 'export const greeting = "hi";\n');
  git(['add', 'greeting.mjs']);
  event('formatter', 'declare', 'greeting.mjs');

  const now = Date.now();
  const since = minutes => now - minutes * 60_000;
  function claim(actor, declared, lastWorked, timeout) {
    const path = join(outbox, `agent-${actor}.jsonl`);
    const declaration = {
      type: 'scope_declared', actor, id: actor + '-claim', paths: ['greeting.mjs'],
      published_at_ms: since(declared), idle_timeout_ms: timeout,
    };
    appendFileSync(path, JSON.stringify(declaration) + '\n');
    if (lastWorked !== undefined) {
      const activity = { type: 'scope_activity', actor, declaration_id: declaration.id,
        published_at_ms: since(lastWorked) };
      appendFileSync(path, JSON.stringify(activity) + '\n');
    }
  }

  claim('inactive', 16);
  claim('active', 16, 2);
  claim('too_late', 16, 0);
  claim('short', 3, 1, 30_000);
  claim('long', 16, undefined, 30 * 60_000);

  const { stderr } = event('formatter', 'check-commit');
  assert.match(stderr, /active claims staged paths/);
  assert.match(stderr, /long claims staged paths/);
  assert.doesNotMatch(stderr, /inactive|too_late|short/);
});

test('records worktree edits and explicit activity for the active declaration',
  { timeout: 10_000 }, async t => {
    const { outbox, worktree, git, event, subscriber } = fixture(t);
    git(['init', '-q']);
    mkdirSync(join(worktree, 'src'));
    const source = join(worktree, 'src', 'greeting.mjs');
    writeFileSync(source, 'export const greeting = "hi";\n');
    event('formatter', 'declare', '--timeout', '30m', 'src/');
    const nextNotice = subscriber('--worktree');
    const declaration = await nextNotice();
    assert.equal(declaration.idle_timeout_ms, 30 * 60_000);

    const journal = join(outbox, 'agent-formatter.jsonl');
    const records = () => readFileSync(journal, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(records().length, 1);
    writeFileSync(source, 'export const greeting = "hello";\n');
    let edit;
    while (!edit && !t.signal.aborted) {
      edit = records().find(entry => entry.source === 'worktree');
      if (!edit) await delay(30, undefined, { signal: t.signal });
    }
    assert.equal(edit.declaration_id, declaration.id);

    event('formatter', 'activity');
    assert.equal(records().find(entry => entry.source === 'manual').declaration_id, declaration.id);
    event('main', 'repair', 'formatter', 'b'.repeat(40), 'Example alert');
    assert.equal((await nextNotice()).type, 'repair_requested');
  });
