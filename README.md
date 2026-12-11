# Agentic development example

An agent team writes directly to `dev`. A dedicated orchestrator batches those
changes, sends a fixed candidate SHA through full CI, and publishes that SHA to
`main`. A release branch records a verified `main` commit.

The [agent instructions](AGENTS.md) describe the roles and push protocol.
