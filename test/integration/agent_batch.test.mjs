import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const client = fileURLToPath(new URL('../../experiments/agent_batch.mjs', import.meta.url));

test('pins a dev candidate and promotes its exact SHA only after full CI', t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-batch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outbox = join(root, 'outbox');
  const tools = join(root, 'tools');
  const responses = join(root, 'workflow_responses.json');
  mkdirSync(outbox);
  mkdirSync(tools);
  const env = { ...process.env, AGENT_ID: 'main', AGENT_OUTBOX: outbox,
    TEST_WORKFLOW_RESPONSES: responses, PATH: tools + delimiter + process.env.PATH };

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
  assert.equal(value('--event'), 'push');
  const response = JSON.parse(readFileSync(process.env.TEST_WORKFLOW_RESPONSES, 'utf8'))[value('--workflow')];
  if (response) {
    assert.equal(value('--branch'), response.headBranch);
    assert.equal(value('--commit'), response.headSha);
  }
  console.log(JSON.stringify(response ? [response] : []));
}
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
    conclusion: 'failure', url: 'https://example.test/full',
  };
  writeFileSync(responses, JSON.stringify({ 'full.yml': failed }));
  assert.deepEqual(batch('status').run, failed);
  assert.match(batch('promote', 1), /Full CI has not succeeded/);
  assert.equal(ref('main'), before);

  const passed = { ...failed, conclusion: 'success' };
  const devRun = { headSha: candidate, headBranch: 'dev', createdAt: new Date(Date.now() - 1_000).toISOString() };
  writeFileSync(responses, JSON.stringify({ 'full.yml': passed, 'fast.yml': devRun }));
  const promotion = batch('promote');
  assert.equal(ref('main'), candidate);
  assert.equal(ref('dev'), later);
  assert.equal(promotion.type, 'main_merged');
  assert.equal(promotion.through, candidate);
  assert.equal(promotion.run_url, passed.url);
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
