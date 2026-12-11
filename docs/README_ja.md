# 運用例

[English](README.md)

どちらの例も `dev → candidate → main` を使います。worker は署名と Gitleaks の
検査を通して `dev` に push し、親は完全 CI とセキュリティ検査を通過した候補を
その SHA のまま昇格します。

| 例 | 連携 |
| --- | --- |
| [outbox を使う](with_outbox_ja.md) | 担当範囲、修正依頼、昇格済み SHA を共有ジャーナルで通知します。 |
| [outbox を使わない](without_outbox_ja.md) | 同じ情報を既存のチャットなどで共有し、GitHub で候補を確認します。 |
