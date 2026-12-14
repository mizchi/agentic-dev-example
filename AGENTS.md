# Agent team workflow

| Ref | Writer | Checks |
| --- | --- | --- |
| `dev` | Workers push their own small commits directly. | Gitleaks before every push and on the pushed range in GitHub. Optional fast CI on request or for a new hourly SHA. |
| `main` | One human or AI orchestrator selects and promotes a batch. | Exact candidate Full CI and promotion security before promotion. Both checks also run on published commits. |
| `release/vX.Y.Z` | The orchestrator cuts a release branch from a verified `main` SHA. | Full CI on the release branch. |

## Workers

- Work in a separate checkout from a recorded `dev` SHA. Give each worker a
  distinct ID. Before editing, announce repository-relative files or
  directories in the team's chosen channel. Keep the scope current and
  tell the team when you finish. Coordinate with the worker who owns any
  overlapping paths.
- Sign each commit with the worker's configured key, including commits
  recreated by rebase. Include `Agent-Id` and `Task-Id` trailers on every
  worker commit. Set `AGENT_ID` for the push hook to verify newly published
  `dev` commits against the worker's configured signing fingerprint.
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
- Push the chosen SHA to `candidate/<batch>` to run `Full CI`. Inspect the exact SHA, branch and workflow result. On failure, assign a scoped fix and a regression test. Publish the fix to `dev` through the worker protocol, then select and verify a fresh candidate.
- When a candidate fails a check or needs changes, send a repair request in
  the team's channel. Include the worker, exact candidate SHA, reason, and
  check URL when available. The worker sends back the fix SHA and results.
- Promote the exact successful candidate SHA. Verify ancestry and use an
  explicit lease on the observed `main` SHA. If `main` moved, start a new
  promotion decision. A later `dev` push belongs to a later batch.
- After the remote confirms promotion, share the previous and promoted
  `main` SHAs and the check links in the team's channel. Workers keep rebasing
  unpublished work onto `dev`.
- Cut each `release/vX.Y.Z` from a specific `main` SHA that passed Full CI and
  promotion security on `main`.
- Monitor the checks for the current branch SHAs. On direct `main`, respond
  promptly to confirmed failures, use the last passing SHA as the recovery
  reference, and verify each recovery commit.

The standard workflow uses Git, GitHub Actions, and the team's existing
channel. [Manual worker and promotion steps](docs/without_outbox.md)

## Optional outbox

- Share an absolute local `AGENT_OUTBOX` directory or configure an
  `AGENT_OUTBOX_SSH` alias for remote workers. Publish `scope_declared` before
  editing, subscribe to notifications, and publish `scope_released` when done.
  The pre-commit hook warns about active scopes that overlap staged files or
  the worker's declaration. Set `AGENT_ID` and `AGENT_TASK` so the commit hook
  adds the worker trailers.
- Use `watch --worktree` to record edits inside the scope. In-scope commits
  also record work. Use `activity` for work without file changes. A scope
  expires after 15 minutes without a work record by default. Change the idle
  interval with `declare --timeout 30m` and declare again after expiry.
- Use `agent_batch.mjs stage-squash BATCH` to sign task commits, check the
  resulting tree against the pinned `dev` SHA, and record `Dev-Through`.
  Use `stage BATCH` for the original prototype history or maintenance.
  Inspect `status BATCH` and run `promote BATCH` after both checks pass and
  you have reviewed the candidate. Use a new batch name for a new candidate.
- Send `repair_requested` through the outbox. The batch command records
  `main_merged` and promotion timing after confirming the remote. Run
  `agent_outbox.mjs` with `--relay-only` alongside the batch command.
- Use `agent_health.mjs watch` and `report` to sample branch health in the
  shared directory.

[Outbox setup and examples](docs/with_outbox.md)

## Sample

Node.js 24 with npm. `npm run check:fast` runs syntax lint and unit tests.
`npm run check:full` also exercises outbox integration and requires the
[`mizchi/outbox` binary](https://github.com/mizchi/outbox). CI installs it
for those tests. To run them locally, install it with
`sh experiments/install_outbox.sh PATH` and put it on `PATH` as `outbox` or
set `OUTBOX_BIN` to its installed path.
