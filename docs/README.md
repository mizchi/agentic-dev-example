# Workflow examples

[日本語](README_ja.md)

Both guides use `dev → candidate → main`. Workers push signed commits to
`dev` with Gitleaks enabled. The orchestrator promotes the exact candidate
that passes Full CI and promotion security.

1. [Git and GitHub Actions](without_outbox.md) covers the standard flow. Share scopes, repair requests, and promoted SHAs in your existing team channel.
2. [Optional outbox setup](with_outbox.md) adds automatic notifications, commit-time scope warnings, and batch commands.
