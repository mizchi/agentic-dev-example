# Agentic development example

An agent team writes directly to `dev`. A dedicated orchestrator batches those
changes, sends a fixed candidate SHA through full CI, and publishes that SHA to
`main`. A release branch records a verified `main` commit.

The [agent instructions](AGENTS.md) describe the roles and push protocol.

Read the [Japanese walkthrough](article.md) for the recorded push collision,
failed integration check, scoped repair, and release.

With Node.js 24 and npm, run:

```sh
npm run check:full
node src/cli.mjs --upper --json Ada
```

The CLI prints `{"greeting":"HELLO, ADA!"}`.

## Notify real agents after a promotion

With the Codex and Claude Code CLIs signed in, run this from the example clone:

```sh
outbox=$(mktemp -d)
node experiments/agent_outbox.mjs "$outbox"
```

After `ARMED`, have the main session promote a verified candidate from `dev`
to `main` using [AGENTS.md](AGENTS.md). The experiment observes both remote refs
and records one `main_merged` event in `main.jsonl` with the previous and promoted
`main` SHAs. Both agent subprocesses acknowledge the promoted SHA in
`receipts.jsonl`. Keep the outbox path outside the clone. A native subagent can
watch the same directory for `main.jsonl` and report the SHA independently.

The run exits after one batch or a two-minute timeout. It polls Git for the
remote ref and uses filesystem events for local delivery. Agent stderr is
saved alongside the receipts.
