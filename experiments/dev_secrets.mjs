import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const commitId = /^[0-9a-f]{40}$/;
const zero = '0'.repeat(40);

export function scanDevPush(before, head) {
  if (!commitId.test(before ?? '') || !commitId.test(head ?? '') || head === zero) {
    throw new Error('Gitleaks requires full before and head SHAs for dev');
  }
  if (before === head) return;

  const baseExists = before !== zero &&
    spawnSync('git', ['cat-file', '-e', before + '^{commit}'], { stdio: 'ignore' }).status === 0;
  const revisions = baseExists ? before + '..' + head : head;
  const policy = mkdtempSync(join(tmpdir(), 'agent-dev-secrets-'));
  try {
    const config = join(policy, 'gitleaks.toml');
    const ignore = join(policy, '.gitleaksignore');
    writeFileSync(config, '[extend]\nuseDefault = true\n');
    writeFileSync(ignore, '');
    execFileSync('gitleaks', [
      'git', '--config', config, '--gitleaks-ignore-path', ignore, '--ignore-gitleaks-allow',
      '--redact=100', '--no-banner', '--verbose',
      '--log-opts=--full-history --text --diff-merges=first-parent ' + revisions, '.',
    ], { stdio: ['ignore', 'inherit', 'inherit'] });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install Gitleaks before publishing dev');
    throw new Error('Gitleaks did not pass for ' + revisions);
  } finally {
    rmSync(policy, { recursive: true, force: true });
  }
}
