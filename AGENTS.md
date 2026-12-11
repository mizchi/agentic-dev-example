# Agent team workflow

| Ref | Writer | Checks |
| --- | --- | --- |
| `dev` | Workers push their own small commits directly. | Gitleaks before every push and on the pushed range in GitHub. Optional fast CI on request or for a new hourly SHA. |
| `main` | One human or AI orchestrator selects and promotes a batch. | Exact candidate Full CI and promotion security before promotion. Both checks also run on published commits. |
| `release/vX.Y.Z` | The orchestrator cuts a release branch from a verified `main` SHA. | Full CI on the release branch. |

## Workers

- Work in a separate checkout from a recorded `dev` SHA. Give each active worker
  a distinct `AGENT_ID`. Use the same outbox through an absolute
  `AGENT_OUTBOX` directory or an `AGENT_OUTBOX_SSH` alias for remote workers.
  Before editing, publish `scope_declared` with repository-relative files or
  directories. Subscribe to the outbox, update your declaration when the task
  moves, and publish `scope_released` when you finish.
- Use `watch --worktree` in your checkout to record edits inside your scope.
  The commit hook records in-scope commit activity. Use `activity` when doing
  work that does not touch files. A scope expires after 15 minutes without
  recorded work by default. Pass `declare --timeout 30m` to change the idle
  interval, and declare again before resuming after expiry.
- Enable the sample pre-commit hook for agent commits. It reports overlap
  with known active scopes and staged files outside your declaration. Review
  the warning and coordinate with the named worker before pushing overlap.
- Set `AGENT_TASK` before committing. The commit hook adds `Agent-Id` and
  `Task-Id`. Sign each commit with the worker's configured key, including
  commits recreated by rebase. The pre-push hook checks newly published `dev`
  commits against that worker's configured signing fingerprint.
- Install Gitleaks and keep the repository hooks enabled. The pre-push hook
  requires Gitleaks to pass for the commits being published to `dev`. GitHub
  runs Dev secrets for every `dev` push.
- Make one anchor commit with a unique subject per task in a batch. Use
  `git commit -S --fixup=<anchor>` for later commits in the same task. If the
  last anchor already reached `main`, start another anchor in the next batch.
- Commit each verified increment. At each commit boundary, fetch `dev` and
  rebase your unpublished commits when its HEAD has advanced. Repeat before
  pushing if another worker landed changes. Run the local checks that cover
  your changes after rebasing and send the published SHA, results, and
  integration risks to the orchestrator. Use `gh workflow run fast.yml --ref
  dev` when a GitHub fast check would help. A green dev workflow is optional.
- Append to `dev` with an explicit lease on the SHA you based the change on. Check ancestry first:

  ```sh
  git merge-base --is-ancestor "$base" HEAD &&
    git push --force-with-lease="refs/heads/dev:$base" origin HEAD:refs/heads/dev
  ```

- A stale lease means another writer won. Fetch `dev`, record its new SHA, rebase your unpublished work, rerun checks and retry with the new lease. Keep all published commits. Escalate overlapping changes you cannot resolve within your scope.
- Leave CI, release branches and promotion to the orchestrator.

## Orchestrator

- The main session is the only agent that promotes commits from `dev` to
  `main`. Workers send changes to `dev` and continue from its latest HEAD.
- Group new `dev` heads into batches. A push notification, a poll, or a worker
  reporting its pushed SHA can wake the orchestrator. Keep one promotion in flight.
- When a batch closes, record the observed `dev` and `main` SHAs and the worker assignments. Use a separate checkout to inspect the batch while workers continue writing to `dev`.
- Use `agent_batch.mjs stage-squash BATCH` for signed worker commits. It signs
  the task commits with the orchestrator key, checks the resulting tree against
  the pinned `dev` SHA, and records the `Dev-Through` checkpoint. `stage BATCH`
  provides the original direct path for prototype history and maintenance.
  Use `status BATCH` to inspect Full CI and promotion security for the exact
  candidate SHA. Run `promote BATCH` when both pass and the reviewed candidate
  is ready. Use a new batch name for a new candidate.
- Push the chosen SHA to `candidate/<batch>` to run `Full CI`. Inspect the exact SHA, branch and workflow result. On failure, assign a scoped fix and a regression test. Publish the fix to `dev` through the worker protocol, then select and verify a fresh candidate.
- When a candidate fails a check the worker has not addressed, or the batch
  diverges from its intended behavior, publish `repair_requested`. Name the
  worker, exact candidate SHA, observed problem, and CI link when available.
  Keep that candidate out of `main` and ask the worker to fix it on `dev` and
  add the regression test when applicable. Workers act on requests naming
  their `AGENT_ID` and send back the new SHA and verification.
- Promote the exact successful candidate SHA. Keep `main` history by verifying ancestry and using an explicit lease on the observed `main` SHA. If `main` moved, start a new promotion decision. A later `dev` push belongs to a later batch.
- After the remote confirms the promotion, append a `main_merged` event to
  the shared outbox. Include the previous `main` SHA and the promoted SHA
  (`through`) so active workers know what has reached `main`. Workers still
  rebase unpublished work onto `dev`.
  The batch command records the event and timing after confirming the remote.
  Run `agent_outbox.mjs` with `--relay-only` when using the batch command.
- Cut each `release/vX.Y.Z` from a specific `main` SHA that passed Full CI and
  promotion security on `main`.
- Monitor the current branch SHAs with `agent_health.mjs watch`. On direct
  `main`, respond to a confirmed failure promptly and use the report's last
  passing SHA as the recovery reference. Verify each recovery commit.

## Sample

Node.js 24 with npm. `npm run check:fast` runs syntax lint and unit tests.
`npm run check:full` adds tests against the CLI and requires the
[`mizchi/outbox` binary](https://github.com/mizchi/outbox). Install it with
`sh experiments/install_outbox.sh PATH` and put it on `PATH` as `outbox` or set
`OUTBOX_BIN` to its installed path.

The [outbox example](docs/with_outbox.md) shows the event commands and hook
setup. The [manual example](docs/without_outbox.md) shows the same branch flow
using Git, GitHub Actions, and a separate team channel.
