# Agentic development example

[English](README.md)

複数のエージェントが `dev` に直 push します。人間または AI の親が変更をまとめ、
候補の SHA を GitHub Actions で検証してから `main` に昇格させます。
リリースブランチは検証済みの `main` の SHA から切ります。

[prototype-v0.1](https://github.com/mizchi/agentic-dev-example/tree/prototype-v0.1) は、
直 push、昇格、共有 outbox を実演した時点のスナップショットです。

[エージェント向け規約](AGENTS.md) · [実演記事](article.md)

まずは [Git と GitHub Actions の手順](docs/without_outbox_ja.md)を使い、
既存のチャットや Issue で連携します。通知は [任意の outbox 設定](#任意の-outbox)で
自動化できます。[運用例の一覧](docs/README_ja.md)

## 運用パターン

| 流れ | 用途 |
| --- | --- |
| `dev → candidate → main` | エージェントが並行作業し、親が検証済みの候補を昇格。 |
| `main` 直 push | プロトタイプや乖離の少ない個人ライブラリ。push 後に完全 CI とセキュリティ検査。 |

検証済みの `main` から、プロジェクトに応じた配信経路を選べます。このデモは
ブランチの検査までを実装しています。

| `main` から | よくある用途 |
| --- | --- |
| `release/vX.Y.Z` | ライブラリや CLI のバージョン配布 |
| `production` | 検証済み SHA の Web アプリ本番配信 |
| `release/hotfix-*` | 対象リリースから緊急修正を切り、修正を `main` にも反映 |

## 作業の流れ

```mermaid
flowchart TD
  W["子エージェント"]
  T["チームのチャットや Issue"]
  D["dev · Gitleaks 必須・簡易 CI 任意"]
  P["親セッション"]
  C["候補の完全 CI とセキュリティ検査"]
  M["main"]
  R["リリースブランチ"]

  W -->|"担当範囲と push 済み SHA を共有"| T
  T -->|"担当範囲の更新と修正依頼"| W
  W -->|"署名付きコミットを push"| D
  D -->|"変更をまとめる"| P
  P -->|"候補 SHA を検証"| C
  C -->|"検査の失敗を通知"| P
  P -->|"修正依頼と昇格結果を共有"| T
  C -->|"検証済み SHA を昇格"| M
  M -->|"検証済み SHA から切り出し"| R
```

編集前に担当範囲を確認し、push した SHA をチームの連絡先で共有します。
候補に修正が必要な場合、親は候補 SHA、修正内容、取得できる場合は検査 URL を
共有します。昇格後は検証済みの `main` の SHA と検査結果を伝えます。

## 実行手順

Node.js 24 と npm で CLI と簡易チェックを実行します。

```sh
npm run check:fast
node src/cli.mjs --upper --json Ada
```

CLI の出力は `{"greeting":"HELLO, ADA!"}` です。

## タスク単位の署名付き履歴

作業用コミットに署名し、`Agent-Id` と `Task-Id` のトレーラーを付けます。
push 前のフックは、担当者に設定された鍵の指紋と署名を照合します。各チェックアウトで
Git の署名を設定し、検証側には信頼する鍵の指紋を登録します。
[コミット手順](docs/without_outbox_ja.md#作業内容を-dev-に-push-する)

```sh
git config --local agent-signers.formatter.fingerprint "$formatter_fingerprint"
git config --local commit.gpgSign true
```

SSH 署名を使う場合は、各チェックアウトに `gpg.format=ssh`、
`user.signingKey`、`gpg.ssh.allowedSignersFile` を設定します。タスクごとに固有の
件名の起点コミットを用意し、追加変更は同じトレーラーを付けた署名付きの
`--fixup=<anchor>` コミットにします。

## dev の検査

Gitleaks をインストールし、リポジトリのフックを有効にしてから `dev` に
push します。pre-push は push 対象のコミット範囲全体を検査します。GitHub
でも `dev` の push ごとに Dev secrets が走ります。この公開リポジトリでは
GitHub Push Protection も有効です。

エージェントは必要なときに簡易 CI を起動できます。毎時のジョブは現在の
`dev` SHA に対応する実行がまだない場合だけ起動します。`dev` がない構成では
このジョブをスキップします。昇格の条件は候補の
完全 CI とセキュリティ検査です。

```sh
gh workflow run fast.yml --ref dev
```

## バッチの昇格

固定した候補 SHA を push し、その SHA に対応する GitHub Actions の検査が
両方通ったことを確認してから昇格します。
[手動の昇格手順](docs/without_outbox_ja.md#検証済みの候補を昇格する)

## 昇格前のセキュリティ検査

完全 CI の後で、`main` 側のワークフローが候補 SHA を Gitleaks と actionlint で
検査します。squash した場合は元の `dev` 履歴も対象です。ログ上の秘密値は
伏せます。親は昇格前に、検査が候補 SHA と完全 CI の実行試行に対応している
ことを確認します。

## ブランチの健全性と復帰

リモートの現在の SHA と、それに対応する検査結果を記録します。直 push の
`main` で失敗を確認したら、最後に通った SHA を復帰の基準にします。原因の変更を
打ち消すのが早ければ revert をコミットし、配信は新しい HEAD の検証後に行います。

観測を自動化する場合は [ブランチの健全性レポート](docs/with_outbox_ja.md#ブランチの健全性レポート)を使えます。

## 任意の outbox

共有 JSONL outbox を導入すると、担当範囲の変更、修正依頼、昇格済み SHA の通知を
自動化できます。コミットフックによる範囲の重複警告や、バッチコマンドによる
squash と昇格も使えます。[outbox の導入手順](docs/with_outbox_ja.md)

- [SSH 経由のリモート worker](docs/with_outbox_ja.md#リモート-worker)
- [Codex と Claude Code の実演](docs/with_outbox_ja.md#実エージェントでの実演)
