# With outbox

[日本語](with_outbox_ja.md)

This optional setup adds a shared JSONL journal to the
[Git and GitHub Actions workflow](without_outbox.md). Run the examples from
the repository root and use the same journal for the orchestrator and each
worker. Follow the [signing and push rules](../AGENTS.md).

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

Use Node.js 24, npm, and the pinned [`mizchi/outbox` binary](https://github.com/mizchi/outbox/releases/tag/v0.1.0).

```sh
mkdir -p "$HOME/.local/bin"
sh experiments/install_outbox.sh "$HOME/.local/bin/outbox"
export OUTBOX_BIN="$HOME/.local/bin/outbox"
npm run check:full
node src/cli.mjs --upper --json Ada
```

The CLI prints `{"greeting":"HELLO, ADA!"}`.

Create one outbox outside the clone. Give each worker a distinct ID. On the
outbox host, give every agent process the same absolute path. The commit hook
is opt-in and emits advisory warnings.

```sh
export AGENT_OUTBOX=$(mktemp -d)
printf '%s\n' "$AGENT_OUTBOX"
export AGENT_ID=formatter
export AGENT_TASK=uppercase_greeting
git config --local core.hooksPath .githooks
node experiments/agent_events.mjs declare src/format.mjs test/unit/format.test.mjs
```

Use a trailing `/` for a directory scope, such as `src/`. Run `watch` in a
second terminal with the printed path as `AGENT_OUTBOX`. It replays existing notifications
and streams new JSONL events. Publish `release` to close your scope.

```sh
# Subscriber terminal
node experiments/agent_events.mjs watch

# Worker terminal, when done
node experiments/agent_events.mjs release
```

Scopes expire after **15 minutes without recorded work**. Run `watch --worktree`
in the worker's checkout with its `AGENT_ID` to record edits inside the scope.
In-scope commits also record work. Use `activity` while doing work that leaves
files unchanged. An idle subscriber does not extend the timeout. If a scope
has expired, declare it again before resuming.

```sh
node experiments/agent_events.mjs declare --timeout 30m src/
node experiments/agent_events.mjs watch --worktree
# From the worker's other terminal, during work with no file edits
node experiments/agent_events.mjs activity
```

The main session uses the inspected candidate's full SHA and can add a CI run
URL as the final argument. This example uses the earlier failing candidate.

```sh
candidate_sha=6a383b05ca2c4a92305f3c9a96be3a049d101d10
AGENT_ID=main node experiments/agent_events.mjs repair \
  formatter "$candidate_sha" 'Keep the JSON key lowercase when both flags are used.' \
  https://github.com/mizchi/agentic-dev-example/actions/runs/48746856563
```

## Remote workers

Keep the JSONL journals on the orchestrator host. A worker on another machine,
such as an exe.dev VM, uses the same CLI and hooks through SSH. Register a
dedicated worker public key in the outbox host's `authorized_keys` with a forced
command. Use absolute paths for the installed `outbox` binary and the journal.
The orchestrator manages the binary and authorization settings.

```text
restrict,command="/usr/local/bin/outbox serve /srv/outbox exe-worker-1 scope_declared scope_activity scope_released" ssh-ed25519 WORKER_PUBLIC_KEY
```

On the worker, configure an SSH alias such as `team-outbox` with the outbox
host, login account and dedicated private key (`IdentityFile` and
`IdentitiesOnly yes`). Verify the host key before starting the worker.

```sh
npm run worker -- team-outbox exe-worker-1 parser src/ -- codex
```

Run this from the checkout on an existing exe.dev VM. The command declares
`src/` for task `parser`, watches the worktree and notifications, enables the
repository hooks for the agent process, and releases the scope when it exits.
Replace `codex` with the agent command and arguments you use.
[exe.dev SSH destinations](https://exe.dev/docs/api)

The key selects the writer and the event types it may publish. The outbox
host stamps each event and evaluates the time used by scope expiry. Restarting
a subscription replays the journal, so consumers that resume should keep track
of event IDs. See the [outbox protocol](https://github.com/mizchi/outbox#protocol-and-storage).
When migrating, stop the old publishers, keep the journal directory, and
update the SSH forced commands to use the new binary.

## Promote a batch

With GitHub CLI authenticated, the main session can pin the current `dev` SHA,
inspect its Full CI result, and promote it after reviewing the candidate.
Choose a new batch name when selecting a new candidate after a repair. Configure
Git signing for the orchestrator and register its trusted fingerprint as
`agent-signers.main.fingerprint`.

```sh
# In the orchestrator checkout with the same AGENT_OUTBOX.
export AGENT_ID=main
node experiments/agent_batch.mjs stage-squash batch_001
node experiments/agent_batch.mjs status batch_001
node experiments/agent_batch.mjs promote batch_001
```

`stage-squash` signs the new task commits, verifies that their tree matches the
pinned `dev` tree, and records `Dev-Through` for the next batch. Use `stage`
for the original prototype history. `promote` verifies the exact Full CI run
and its matching security run, then checks the observed `main` ref before pushing. The `main_merged` event includes `batch_to_main_ms` from candidate
selection to remote confirmation. When the matching Fast CI run is available,
`dev_run_to_main_ms` starts at that run's creation time on GitHub.

## Live agent demo

With the Codex and Claude Code CLIs signed in, run the relay with a shared outbox.
It forwards notices to both subprocesses and records acknowledgments in
`receipts.jsonl`. After `ARMED`, declare scopes, request repairs, or promote a
verified `dev` candidate using [AGENTS.md](../AGENTS.md). The relay exits after the
first promotion or a two-minute timeout.

```sh
node experiments/agent_outbox.mjs "$AGENT_OUTBOX"
```

When `agent_batch.mjs promote` publishes the event, run the relay with
`--relay-only`.

## Pi Durable

Use the SSH setup above with a key that may publish `worker_received`.
The worker stores its receipt state in SQLite. See the
[Pi Durable experiment](../experiments/pi_durable/README.md) for the restart test.

```sh
npm run pi-worker -- team-outbox
```

## Branch health report

Run the watcher and report from the same checkout or two terminals sharing the
same absolute `AGENT_OUTBOX` path. Both use `health.jsonl` in that directory.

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
