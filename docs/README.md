# Workflow examples / 運用例

Both examples use `dev → candidate → main`. Workers push signed commits to
`dev` with Gitleaks enabled. The orchestrator promotes the exact candidate
that passes Full CI and promotion security.

どちらの例も `dev → candidate → main` を使います。worker は署名と Gitleaks の
検査を通して `dev` に push し、親は完全 CI とセキュリティ検査を通過した候補を
その SHA のまま昇格します。

| Example / 例 | Coordination / 連携 |
| --- | --- |
| [With outbox / outbox を使う](with_outbox.md) | Publish file scopes, repair requests, and promoted SHAs in the shared journal. / 担当範囲、修正依頼、昇格済み SHA を共有ジャーナルに流します。 |
| [Without outbox / outbox を使わない](without_outbox.md) | Exchange the same information in an existing team channel and verify candidates in GitHub. / 同じ情報を既存の連絡先で共有し、GitHub で候補を確認します。 |
