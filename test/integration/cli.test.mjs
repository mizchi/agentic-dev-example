import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../src/cli.mjs', import.meta.url));

function run(...args) {
  return execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' }).trimEnd();
}

test('prints a plain greeting', () => {
  assert.equal(run('Ada'), 'Hello, Ada!');
});

test('uppercases the greeting without changing the JSON field name', () => {
  assert.deepEqual(JSON.parse(run('--upper', '--json', 'Ada')), {
    greeting: 'HELLO, ADA!',
  });
});
