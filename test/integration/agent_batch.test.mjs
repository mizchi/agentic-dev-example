import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const client = fileURLToPath(new URL('../../experiments/agent_batch.mjs', import.meta.url));
const health = fileURLToPath(new URL('../../experiments/agent_health.mjs', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'agent-batch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outbox = join(root, 'outbox');
  const tools = join(root, 'tools');
  const responses = join(root, 'workflow_responses.json');
  const scanned = join(root, 'gitleaks_calls.jsonl');
  mkdirSync(outbox);
  mkdirSync(tools);
  const env = { ...process.env, AGENT_ID: 'main', AGENT_OUTBOX: outbox,
    TEST_WORKFLOW_RESPONSES: responses, TEST_GITLEAKS_CALLS: scanned,
    PATH: tools + delimiter + process.env.PATH };

  writeFileSync(join(tools, 'gh'), `#!/usr/bin/env node
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const [, , ...args] = process.argv;
const value = option => args[args.indexOf(option) + 1];
if (args[0] === 'repo' && args[1] === 'view') {
  console.log(JSON.stringify({ nameWithOwner: 'test/repo', url: 'https://github.com/test/repo' }));
} else {
  assert.deepEqual(args.slice(0, 2), ['run', 'list']);
  assert.equal(value('--repo'), 'github.com/test/repo');
  const workflow = value('--workflow');
  const event = { 'fast.yml': 'workflow_dispatch', 'promotion_security.yml': 'workflow_run' }[workflow] ?? 'push';
  assert.equal(value('--event'), event);
  const response = JSON.parse(readFileSync(process.env.TEST_WORKFLOW_RESPONSES, 'utf8'))[workflow];
  if (response && !Array.isArray(response)) {
    assert.equal(value('--branch'), response.headBranch);
    assert.equal(value('--commit'), response.headSha);
  }
  console.log(JSON.stringify(Array.isArray(response) ? response : response ? [response] : []));
}
`, { mode: 0o755 });

  writeFileSync(join(tools, 'gitleaks'), `#!/usr/bin/env node
const assert = require('node:assert/strict');
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
assert.equal(args[0], 'git');
assert(args.includes('--redact=100'));
assert(args.includes('--ignore-gitleaks-allow'));
const revisions = args.find(arg => arg.startsWith('--log-opts=')).split(' ').at(-1);
appendFileSync(process.env.TEST_GITLEAKS_CALLS, JSON.stringify(revisions) + '\\n');
process.exitCode = process.env.TEST_GITLEAKS_REJECT === 'yes' ? 1 : 0;
`, { mode: 0o755 });

  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd();
  function batch(command, expected = 0, name = 'scope_trial') {
    const result = spawnSync(process.execPath, [client, command, name], { cwd: root, encoding: 'utf8', env });
    assert.equal(result.status, expected, result.stderr);
    return expected === 0 ? JSON.parse(result.stdout) : result.stderr;
  }
  const ref = branch => git('ls-remote', 'origin', 'refs/heads/' + branch).split('\t')[0];
  function commit(contents) {
    writeFileSync(join(root, 'sample.txt'), contents);
    git('add', 'sample.txt');
    git('commit', '-qm', contents);
    return git('rev-parse', 'HEAD');
  }

  git('init', '-q', '-b', 'main');
  git('init', '-q', '--bare', join(root, 'origin.git'));
  git('remote', 'add', 'origin', join(root, 'origin.git'));
  git('config', 'user.name', 'Batch test');
  git('config', 'user.email', 'batch@example.test');
  const before = commit('initial');
  git('push', '-q', 'origin', 'HEAD:main', 'HEAD:dev');
  return { root, outbox, env, git, batch, responses, ref, commit, before, scanned };
}

test('pins a dev candidate and promotes its exact SHA only after full CI', t => {
  const { git, batch, responses, ref, commit, before, outbox } = fixture(t);
  const candidate = commit('first dev change');
  git('push', '-q', 'origin', 'HEAD:dev');
  const pinned = batch('stage');
  assert.equal(pinned.candidate, candidate);
  assert.equal(pinned.before, before);
  assert.equal(ref('candidate/scope_trial'), candidate);

  const later = commit('later dev change');
  git('push', '-q', 'origin', 'HEAD:dev');
  assert.deepEqual(batch('stage'), pinned);
  assert.equal(ref('candidate/scope_trial'), candidate);

  const failed = {
    headSha: candidate, headBranch: 'candidate/scope_trial', status: 'completed',
    conclusion: 'failure', url: 'https://example.test/full', databaseId: 31, attempt: 2,
  };
  writeFileSync(responses, JSON.stringify({ 'full.yml': failed }));
  assert.deepEqual(batch('status').run, failed);
  assert.match(batch('promote', 1), /Full CI has not succeeded/);
  assert.equal(ref('main'), before);

  const passed = { ...failed, conclusion: 'success' };
  const devRun = { headSha: candidate, headBranch: 'dev', createdAt: new Date(Date.now() - 1_000).toISOString() };
  const security = { headSha: before, displayTitle: 'Security 31.2 @ ' + candidate,
    status: 'completed', conclusion: 'success', url: 'https://example.test/security' };
  const recordRuns = runs => writeFileSync(responses, JSON.stringify({
    'full.yml': passed, 'fast.yml': devRun, 'promotion_security.yml': runs,
  }));
  recordRuns([
    { ...security, headSha: candidate },
    { ...security, displayTitle: 'Security 31.1 @ ' + candidate },
    { ...security, displayTitle: 'Security 31.2 @ ' + later },
  ]);
  assert.equal(batch('status').security, null);
  assert.match(batch('promote', 1), /Promotion security has not succeeded/);
  assert.equal(ref('main'), before);

  recordRuns([{ ...security, conclusion: 'failure' }]);
  assert.equal(batch('status').security.conclusion, 'failure');
  assert.match(batch('promote', 1), /Promotion security has not succeeded/);
  assert.equal(ref('main'), before);

  recordRuns([security]);
  const promotion = batch('promote');
  assert.equal(ref('main'), candidate);
  assert.equal(ref('dev'), later);
  assert.equal(promotion.type, 'main_merged');
  assert.equal(promotion.through, candidate);
  assert.equal(promotion.run_url, passed.url);
  assert.equal(promotion.security_run_url, security.url);
  assert(promotion.batch_to_main_ms >= 0);
  assert(promotion.dev_run_to_main_ms >= 1_000);
  assert.deepEqual(batch('promote'), promotion);
  assert.equal(readFileSync(join(outbox, 'main.jsonl'), 'utf8').trimEnd().split('\n').length, 1);

  const second = batch('stage', 0, 'next_batch');
  assert.equal(second.candidate, later);
  git('switch', '-q', '--detach', candidate);
  commit('main moved');
  git('push', '-q', 'origin', 'HEAD:main');
  writeFileSync(responses, JSON.stringify({
    'full.yml': { ...passed, headBranch: 'candidate/next_batch', headSha: later },
  }));
  assert.match(batch('promote', 1, 'next_batch'), /Main moved/);
  assert.notEqual(ref('main'), later);
});

test('checks signed worker pushes and squashes two consecutive dev batches', t => {
  const { root, outbox, env, git, batch, responses, ref, before } = fixture(t);
  for (const directory of ['.githooks', 'experiments']) {
    cpSync(fileURLToPath(new URL('../../' + directory, import.meta.url)),
      join(root, directory), { recursive: true, filter: path => basename(path) !== 'node_modules' });
  }
  git('config', 'core.hooksPath', '.githooks');
  git('config', 'rebase.updateRefs', 'true');
  git('config', 'gpg.format', 'ssh');
  const signers = [];
  for (const actor of ['worker_a', 'worker_b', 'main']) {
    const key = join(root, actor);
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    const publicKey = readFileSync(key + '.pub', 'utf8');
    signers.push(actor + '@example.test ' + publicKey.trimEnd());
    const fingerprint = execFileSync('ssh-keygen', ['-lf', key + '.pub'], { encoding: 'utf8' }).split(' ')[1];
    git('config', 'agent-signers.' + actor + '.fingerprint', fingerprint);
  }
  writeFileSync(join(root, 'allowed_signers'), signers.join('\n') + '\n');
  git('config', 'gpg.ssh.allowedSignersFile', join(root, 'allowed_signers'));
  git('config', 'user.signingKey', join(root, 'main'));

  function worker(actor, task, args, expected = 0, signer = actor) {
    const result = spawnSync('git', ['-c', 'user.signingKey=' + join(root, signer), ...args], {
      cwd: root, encoding: 'utf8', env: { ...env, AGENT_ID: actor, AGENT_TASK: task },
    });
    assert.equal(result.status, expected, result.stderr);
    return result.stderr;
  }

  assert.match(worker('worker_a', '', ['commit', '--allow-empty', '-qm', 'missing task'], 1), /AGENT_TASK/);
  assert.match(worker('worker_a', 'flags',
    ['commit', '--allow-empty', '-qm', 'wrong owner', '--trailer', 'Agent-Id: worker_b'], 1), /must match/);
  worker('worker_a', 'flags', ['commit', '--allow-empty', '--no-gpg-sign', '-qm', 'unsigned']);
  assert.match(worker('worker_a', 'flags', ['push', 'origin', 'HEAD:dev'], 1), /Invalid signature/);
  assert.equal(ref('dev'), before);
  git('switch', '-q', '--detach', before);
  worker('worker_a', 'flags', ['commit', '--allow-empty', '-qS', '-m', 'wrong key'], 0, 'worker_b');
  assert.match(worker('worker_a', 'flags', ['push', 'origin', 'HEAD:dev'], 1), /wrong signing key/);
  assert.equal(ref('dev'), before);
  git('switch', '-q', '--detach', before);

  function edit(actor, task, file, contents, ...message) {
    writeFileSync(join(root, file), contents);
    git('add', file);
    worker(actor, task, ['commit', '-qS', ...message]);
    worker(actor, task, ['push', 'origin', 'HEAD:dev']);
    return git('rev-parse', 'HEAD');
  }

  const anchor = edit('worker_a', 'flags', 'a.txt', 'A1\n', '-m', 'add flags');
  assert.match(git('show', '-s', '--format=%B', anchor), /Agent-Id: worker_a\nTask-Id: flags/);
  edit('worker_b', 'format', 'b.txt', 'B1\n', '-m', 'add format');
  const dev = edit('worker_a', 'flags', 'a.txt', 'A1\nA2\n', '--fixup=' + anchor);
  git('branch', 'dev_snapshot', dev);

  function certify(batchName, candidate, source) {
    const createdAt = new Date(Date.now() - 1_000).toISOString();
    writeFileSync(responses, JSON.stringify({
      'full.yml': { headBranch: 'candidate/' + batchName, headSha: candidate,
        status: 'completed', conclusion: 'success', url: 'https://example.test/squash',
        databaseId: 32, attempt: 1, createdAt },
      'fast.yml': { headBranch: 'dev', headSha: source, createdAt },
      'promotion_security.yml': [{ headSha: ref('main'), displayTitle: 'Security 32.1 @ ' + candidate,
        status: 'completed', conclusion: 'success', url: 'https://example.test/security' }],
    }));
  }

  const first = batch('stage-squash', 0, 'signed_first');
  assert.equal(first.dev_before, before);
  assert.equal(first.dev_through, dev);
  assert.notEqual(first.candidate, dev);
  assert.equal(git('rev-parse', 'dev_snapshot'), dev);
  assert.equal(git('rev-list', '--count', before + '..' + first.candidate), '2');
  assert.equal(git('rev-parse', first.candidate + '^{tree}'), git('rev-parse', dev + '^{tree}'));
  assert.equal(git('log', '--format=%G? %GS', before + '..' + first.candidate),
    'G main@example.test\nG main@example.test');
  certify('signed_first', first.candidate, dev);
  assert.equal(batch('promote', 0, 'signed_first').dev_through, dev);
  assert.equal(ref('main'), first.candidate);
  assert.equal(ref('dev'), dev);

  const nextDev = edit('worker_a', 'follow_up', 'a.txt', 'A1\nA2\nA3\n', '-m', 'extend flags');
  const next = batch('stage-squash', 0, 'signed_next');
  assert.equal(next.before, first.candidate);
  assert.equal(next.dev_before, dev);
  assert.equal(next.dev_through, nextDev);
  assert.equal(git('rev-list', '--count', first.candidate + '..' + next.candidate), '1');
  certify('signed_next', next.candidate, nextDev);
  assert.equal(batch('promote', 0, 'signed_next').through, next.candidate);
  assert.equal(ref('main'), next.candidate);
  assert.equal(ref('dev'), nextDev);
  assert.equal(readFileSync(join(outbox, 'main.jsonl'), 'utf8').trimEnd().split('\n').length, 2);

  const order = edit('worker_a', 'order', 'order.txt', 'A\n', '-m', 'start ordered changes');
  edit('worker_b', 'replace_order', 'order.txt', 'B\n', '-m', 'replace ordered changes');
  const dependent = edit('worker_a', 'order', 'order.txt', 'C\n', '--fixup=' + order);
  assert.match(batch('stage-squash', 1, 'order_conflict'), /could not apply|CONFLICT/i);
  assert.equal(ref('candidate/order_conflict'), '');
  assert.equal(ref('main'), next.candidate);
  assert.equal(ref('dev'), dependent);
});

test('reports failing and unverified branch time and separately measures recovery', t => {
  const { root, outbox, env, git, ref, responses, commit } = fixture(t);
  const main = ref('main');
  const dev = commit('advance dev');
  git('push', '-q', 'origin', 'HEAD:dev');
  const origin = git('remote', 'get-url', 'origin');
  const full = { headSha: main, headBranch: 'main', status: 'completed', conclusion: 'success',
    databaseId: 42, attempt: 1, url: 'https://example.test/main' };
  const security = { headSha: main, displayTitle: 'Security 42.1 @ ' + main,
    status: 'completed', conclusion: 'failure', url: 'https://example.test/security' };
  writeFileSync(responses, JSON.stringify({ 'full.yml': full, 'promotion_security.yml': [security] }));
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [health, ...args], {
    cwd: root, encoding: 'utf8', env,
  }));
  const live = run('observe');
  assert.equal(live.dev.sha, dev);
  assert.equal(live.dev.state, 'unchecked');
  assert.equal(live.main.state, 'failing');
  const devSecrets = { headSha: dev, headBranch: 'dev', status: 'completed', conclusion: 'failure',
    url: 'https://example.test/dev-secret-check' };
  writeFileSync(responses, JSON.stringify({ 'dev_secrets.yml': devSecrets,
    'full.yml': full, 'promotion_security.yml': [security] }));
  const failedDev = run('observe');
  assert.equal(failedDev.dev.state, 'failing');
  assert.deepEqual(failedDev.dev.checks, [devSecrets.url]);
  git('push', '-q', 'origin', ':dev');
  const direct = run('observe');
  assert.equal(direct.dev, null);
  assert.equal(direct.main.state, 'failing');

  const journal = join(outbox, 'health.jsonl');
  const now = Date.now();
  const ticks = [
    [300, 'failing', 'passing'],
    [240, 'unchecked', 'failing'],
    [180, 'passing', 'unchecked'],
    [60, null, 'failing'],
    [30, null, 'passing'],
    [10, null, 'failing'],
  ];
  writeFileSync(journal, '');
  for (const [seconds, devState, mainState] of ticks) {
    appendFileSync(journal, JSON.stringify({ origin, observed_at_ms: now - seconds * 1000,
      dev: devState ? { sha: dev, state: devState } : null, main: { sha: main, state: mainState } }) + '\n');
  }
  const report = run('report', '1', '90');
  assert.equal(report.dev.failing_ms, 60_000);
  assert.equal(report.dev.unchecked_ms, 60_000);
  assert.equal(report.dev.passing_ms, 90_000);
  assert.equal(report.dev.unobserved_ms, 3_390_000);
  assert.equal(report.dev.recovered_incidents, 1);
  assert.equal(report.dev.longest_recovery_ms, 120_000);
  assert.equal(report.main.recovered_incidents, 1);
  assert.equal(report.main.longest_recovery_ms, 210_000);
  assert(report.main.open_recovery_ms >= 10_000);
  assert.equal(report.main.last_passing_sha, main);
});

test('requires a Gitleaks pass on the outgoing dev range even without an agent identity', t => {
  const { root, env, git, ref, commit, before, scanned } = fixture(t);
  for (const directory of ['.githooks', 'experiments']) {
    cpSync(fileURLToPath(new URL('../../' + directory, import.meta.url)),
      join(root, directory), { recursive: true, filter: path => basename(path) !== 'node_modules' });
  }
  git('config', 'core.hooksPath', '.githooks');
  const candidate = commit('push after Gitleaks');
  for (const actor of ['', 'main']) {
    const push = spawnSync('git', ['push', 'origin', 'HEAD:dev'], {
      cwd: root, encoding: 'utf8', env: { ...env, AGENT_ID: actor, TEST_GITLEAKS_REJECT: 'yes' },
    });
    assert.notEqual(push.status, 0);
    assert.match(push.stderr, /Gitleaks did not pass/);
    assert.equal(ref('dev'), before);
  }
  const accepted = spawnSync('git', ['push', 'origin', 'HEAD:dev'], { cwd: root, encoding: 'utf8', env });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(ref('dev'), candidate);
  assert.deepEqual(readFileSync(scanned, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    Array(3).fill(before + '..' + candidate));
});
