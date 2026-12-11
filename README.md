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
