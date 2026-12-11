# Agentic development example

[日本語](README.ja.md)

An agent team writes directly to `dev`. A human or AI orchestrator batches
those changes, checks a fixed candidate SHA in GitHub Actions, and promotes it
to `main`. A release branch records a verified `main` commit.

The [prototype-v0.1 snapshot](https://github.com/mizchi/agentic-dev-example/tree/prototype-v0.1)
preserves the direct-push, promotion, and shared-outbox demo.

[Agent instructions](AGENTS.md) · [Walkthrough (Japanese)](article.md)

- [Workflow examples](docs/README.md)
- [With outbox](docs/with_outbox.md)
- [Without outbox](docs/without_outbox.md)

## Operating patterns

| Flow | Use |
| --- | --- |
| `dev → candidate → main` | Agents integrate in parallel. A human or AI promotes verified batches. |
| Direct pushes to `main` | Prototypes and personal libraries with little expected divergence. Full CI and security run after each push. |

Verified `main` can feed different delivery paths. The demo includes branch
checks and leaves each project's deployment and publishing commands to its
environment.

| From `main` | Typical use |
| --- | --- |
| `release/vX.Y.Z` | Library or CLI version delivery |
| `production` | Web application deployment from a verified `main` SHA |
| `release/hotfix-*` | Urgent patch cut from the affected release baseline, with the fix propagated to `main` |

## Shared outbox

```mermaid
flowchart TD
  W["Workers"]
  O["Shared JSONL outbox"]
  H["Git hooks"]
  D["dev · required Gitleaks + optional Fast CI"]
  P["Orchestrator"]
  C["Candidate · Full CI and security"]
  M["main"]
  R["release"]

  W -->|"declare or release scope"| O
  O -->|"scope and repair notices"| W
  O -->|"active scopes"| H
  H -->|"warn on overlap"| W
  W -->|"direct push"| D
  D -->|"batch changes"| P
  P -->|"verify exact SHA"| C
  C -->|"fails or needs revision"| P
  P -->|"repair_requested"| O
  C -->|"parent promotes verified SHA"| M
  M -->|"main_merged by parent"| O
  M -->|"release from verified SHA"| R
```

Each worker declares its files and directories in the shared outbox before
editing. All subscribers can see the declaration. At commit time the Git hook
compares staged paths and the worker's declared scope with active peer scopes.
Warnings name the worker and paths so the team can coordinate before pushing.

The main session sends `repair_requested` when a candidate fails a check or
needs changes to meet the task. The event names the responsible worker,
candidate SHA, and reason. Once both promotion checks pass and the SHA reaches
`main`, the main session broadcasts `main_merged`.

## Try it

```sh
npm run check:fast
node src/cli.mjs --upper --json Ada
```

The CLI prints `{"greeting":"HELLO, ADA!"}`.

### Remote workers

See the [remote worker setup](docs/with_outbox.md#remote-workers--リモート-worker)
for the one-command launcher, SSH keys, and exe.dev setup.

## Signed task history

Workers push straight to `dev`. The commit hook fills in `Agent-Id` and
`Task-Id` from the environment. The pre-push hook checks that the new commits
carry a valid signature from that worker's trusted fingerprint. Configure
Git commit signing in each checkout and configure the trusted worker and
orchestrator fingerprints where you verify them.

```sh
git config --local agent-signers.formatter.fingerprint "$formatter_fingerprint"
git config --local commit.gpgSign true
git commit -S -m 'feat: support uppercase greetings'
anchor=$(git rev-parse HEAD)
# Stage a follow-up for the same task first.
git commit -S --fixup="$anchor"
```

For SSH signing, set `gpg.format=ssh`, `user.signingKey`, and
`gpg.ssh.allowedSignersFile` in the relevant checkouts. Configure
`agent-signers.main.fingerprint` for the orchestrator. The signed promotion
path uses `stage-squash` with one uniquely titled anchor per task in a batch.

## Dev checks

Install Gitleaks and enable the repository hooks before pushing to `dev`.
The pre-push hook scans the complete outgoing commit range. GitHub runs the
Dev secrets workflow for every `dev` push. GitHub Push Protection is also
enabled on the public demo repository.

Workers can request Fast CI explicitly. The scheduler checks `dev` every hour
and dispatches Fast CI when the current SHA has no matching dispatch run yet.
On a repository with direct `main` and no `dev` branch, it skips this check.
Full CI and promotion security remain the promotion gates.

```sh
gh workflow run fast.yml --ref dev
```

## Promote a batch

Follow the [outbox batch commands](docs/with_outbox.md#promote-a-batch--バッチの昇格)
or the [manual GitHub checks](docs/without_outbox.md#promote-the-verified-candidate).

## Promotion security

After Full CI, the trusted workflow on `main` scans the exact candidate with
Gitleaks and actionlint. For a squashed candidate, it also scans the pinned
`dev` history. Secrets in scan logs are redacted. The orchestrator checks that
the security run matches the candidate SHA and the corresponding Full CI run
attempt before promotion.

## Branch health and recovery

Collect the current remote heads and record their matching check results.
For direct `main`, use the last passing SHA as the recovery reference as soon
as a failure is confirmed. Revert the offending change with a new commit when
that is the fastest safe recovery, then verify the new head before delivery.

```sh
node experiments/agent_health.mjs watch 60
# From a second terminal using the same outbox
node experiments/agent_health.mjs report 24 120
```

The report separates passing, failing, unchecked, and unobserved intervals.
It carries each observation forward for at most the max-gap argument in
seconds. Recovery is elapsed time from the first observed failure to the
next passing check, with any still-open recovery shown separately. These
are sampled branch health measurements. An unchecked `dev` SHA and a gap in
observation have their own totals.

## Live agent demo

See the [Codex and Claude Code relay](docs/with_outbox.md#live-agent-demo--実エージェントでの実演).
