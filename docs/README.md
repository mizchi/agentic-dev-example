# Workflow examples

[日本語](README_ja.md)

Both examples use `dev → candidate → main`. Workers push signed commits to
`dev` with Gitleaks enabled. The orchestrator promotes the exact candidate
that passes Full CI and promotion security.

| Example | Coordination |
| --- | --- |
| [With outbox](with_outbox.md) | Publish file scopes, repair requests, and promoted SHAs in the shared journal. |
| [Without outbox](without_outbox.md) | Exchange the same information in an existing team channel and verify candidates in GitHub. |
