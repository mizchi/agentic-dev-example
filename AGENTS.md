# Agent team workflow

| Ref | Writer | Checks |
| --- | --- | --- |
| `dev` | Workers push their own small commits directly. | Syntax lint and unit tests. |
| `main` | One orchestrator selects and promotes a batch. | Full CI on the candidate SHA before promotion and again on the published ref. |
| `release/vX.Y.Z` | The orchestrator cuts a release branch from a verified `main` SHA. | Full CI on the release branch. |

## Workers

- Read this file and the task's file scope. Work in a separate checkout from a recorded `dev` SHA.
- Commit each verified increment. At each commit boundary, fetch `dev` and
  rebase your unpublished commits when its HEAD has advanced. Repeat before
  pushing if another worker landed changes. Rerun `npm run check:fast` after
  rebasing and send the published SHA, tests, and integration risks to the
  orchestrator.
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
- Promote the exact successful candidate SHA. Keep `main` history by verifying ancestry and using an explicit lease on the observed `main` SHA. If `main` moved, start a new promotion decision. A later `dev` push belongs to a later batch.
- After the remote confirms the promotion, append a `main_merged` event to
  the shared outbox. Include the previous `main` SHA and the promoted SHA
  (`through`) so active workers know what has reached `main`. Workers still
  rebase unpublished work onto `dev`.
- Cut each `release/vX.Y.Z` from a specific `main` SHA that passed `Full CI` on `main`.

## Sample

Node.js 24 with npm. `npm run check:fast` runs syntax lint and unit tests.
`npm run check:full` adds tests against the CLI. The sample has zero package dependencies.
