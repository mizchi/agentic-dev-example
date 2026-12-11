import { execFileSync } from 'node:child_process';

function run(...args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 20_000 }).trimEnd();
}

export function workflows(origin) {
  const { nameWithOwner, url } = JSON.parse(run('repo', 'view', origin, '--json', 'nameWithOwner,url'));
  const repository = new URL(url).host + '/' + nameWithOwner;
  function list(workflow, candidate, event, limit, ...filters) {
    return JSON.parse(run('run', 'list', '--repo', repository, '--workflow', workflow,
      '--commit', candidate, '--event', event, '--limit', limit, '--json',
      'headSha,headBranch,status,conclusion,createdAt,url,displayTitle,databaseId,attempt', ...filters));
  }

  return {
    latest(workflow, branch, candidate, event = 'push') {
      const [evidence] = list(workflow, candidate, event, '1', '--branch', branch);
      if (evidence && (evidence.headSha !== candidate || evidence.headBranch !== branch)) {
        throw new Error('Workflow run does not match the pinned candidate');
      }
      return evidence ?? null;
    },
    security(record, full) {
      if (!passed(full)) return null;
      const title = 'Security ' + full.databaseId + '.' + full.attempt + ' @ ' + record.candidate;
      return list('promotion_security.yml', record.before, 'workflow_run', '100').find(entry =>
        entry.headSha === record.before && entry.displayTitle === title) ?? null;
    },
  };
}

export function passed(run) {
  return run?.status === 'completed' && run.conclusion === 'success';
}
