# 運用例

[English](README.md)

どちらの例も `dev → candidate → main` を使います。worker は署名と Gitleaks の
検査を通して `dev` に push し、親は完全 CI とセキュリティ検査を通過した候補を
その SHA のまま昇格します。

1. [Git と GitHub Actions の基本手順](without_outbox_ja.md)では、担当範囲、修正依頼、昇格済み SHA を既存のチャットなどで共有します。
2. [任意の outbox 設定](with_outbox_ja.md)では、自動通知、コミット時の担当範囲の警告、バッチコマンドを追加できます。
