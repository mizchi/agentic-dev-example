# Agentic development example

[日本語](README.ja.md)

An agent team writes directly to `dev`. A human or AI orchestrator batches
those changes, checks a fixed candidate SHA in GitHub Actions, and promotes it
to `main`. A release branch records a verified `main` commit.

The [prototype-v0.1 snapshot](https://github.com/mizchi/agentic-dev-example/tree/prototype-v0.1)
preserves the direct-push, promotion, and shared-outbox demo.

[Agent instructions](AGENTS.md) · [Walkthrough (Japanese)](article.md)

Start with the [Git and GitHub Actions guide](docs/without_outbox.md), using
your team’s chat or issues for coordination. [Optional outbox setup](#optional-outbox)
automates those notifications. [Workflow examples](docs/README.md)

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

## Workflow

```mermaid
flowchart TD
  W["Workers"]
  T["Team chat or issue"]
  D["dev · required Gitleaks + optional Fast CI"]
  P["Orchestrator"]
  C["Candidate · Full CI and security"]
  M["main"]
  R["release"]

  W -->|"share scope and pushed SHA"| T
  T -->|"scope updates and repair requests"| W
  W -->|"push signed commits"| D
  D -->|"batch changes"| P
  P -->|"verify exact SHA"| C
  C -->|"failed checks"| P
  P -->|"request repairs or report promotion"| T
  C -->|"promote verified SHA"| M
  M -->|"cut from verified SHA"| R
```

Agree on file scopes before editing and report each pushed SHA in the team
channel. If a candidate needs repair, the orchestrator shares the candidate
SHA, the requested fix, and the check URL when available. After promotion,
the orchestrator shares the verified `main` SHA and check results.

## Try it

Run the CLI and fast checks with Node.js 24 and npm.

```sh
npm run check:fast
node src/cli.mjs --upper --json Ada
```

The CLI prints `{"greeting":"HELLO, ADA!"}`.

## Signed task history

Sign each worker commit and include the `Agent-Id` and `Task-Id` trailers.
The pre-push hook checks the outgoing commits against the worker's configured
fingerprint. Configure Git commit signing in each checkout and configure the
trusted fingerprints where you verify signatures. [Worker commit example](docs/without_outbox.md#publish-a-worker-change)

```sh
git config --local agent-signers.formatter.fingerprint "$formatter_fingerprint"
git config --local commit.gpgSign true
```

For SSH signing, set `gpg.format=ssh`, `user.signingKey`, and
`gpg.ssh.allowedSignersFile` in the relevant checkouts. Give each task an
anchor commit with a unique subject. For follow-ups, use a signed
`--fixup=<anchor>` commit with the same task trailers.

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

Publish a fixed candidate SHA and verify both matching runs in GitHub Actions
before promoting it. [Manual promotion steps](docs/without_outbox.md#promote-the-verified-candidate)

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

For automated sampling, see the [branch health report](docs/with_outbox.md#branch-health-report).

## Optional outbox

Use the shared JSONL outbox to deliver scope changes, repair requests, and
promoted SHAs. It also lets commit hooks warn about overlap and the orchestrator
squash and promote verified batches with the batch command. [Outbox setup](docs/with_outbox.md)

- [Remote workers over SSH](docs/with_outbox.md#remote-workers)
- [Codex and Claude Code relay](docs/with_outbox.md#live-agent-demo)
