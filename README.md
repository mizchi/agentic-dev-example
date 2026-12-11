# Agentic development example

An agent team writes directly to `dev`. A human or AI orchestrator batches
those changes, checks a fixed candidate SHA in GitHub Actions, and promotes it
to `main`. A release branch records a verified `main` commit.

複数のエージェントが `dev` に直 push します。人間または AI の親が変更をまとめ、
候補の SHA を GitHub Actions で検証してから `main` に昇格させます。
リリースブランチは検証済みの `main` の SHA から切ります。

The [prototype-v0.1 snapshot](https://github.com/mizchi/agentic-dev-example/tree/prototype-v0.1)
preserves the direct-push, promotion, and shared-outbox demo.

[prototype-v0.1](https://github.com/mizchi/agentic-dev-example/tree/prototype-v0.1) は、
直 push、昇格、共有 outbox を実演した時点のスナップショットです。

[Agent instructions / エージェント向け規約](AGENTS.md) · [Japanese walkthrough / 実演記事](article.md)

- [Workflow examples / 運用例](docs/README.md)
- [With outbox / outbox を使う例](docs/with_outbox.md)
- [Without outbox / outbox を使わない例](docs/without_outbox.md)

## Operating patterns / 運用パターン

| Flow / 流れ | Use / 用途 |
| --- | --- |
| `dev → candidate → main` | Agents integrate in parallel. A human or AI promotes verified batches. / エージェントが並行作業し、親が検証済みの候補を昇格。 |
| Direct `main` / `main` 直 push | Prototypes and personal libraries with little expected divergence. Full CI and security run after each push. / プロトタイプや乖離の少ない個人ライブラリ。push 後に完全 CI とセキュリティ検査。 |

Verified `main` can feed different delivery paths. The demo includes branch
checks and leaves each project's deployment and publishing commands to its
environment.

検証済みの `main` から、プロジェクトに応じた配信経路を選べます。このデモは
ブランチの検査までを実装しています。

| From `main` / `main` から | Typical use / よくある用途 |
| --- | --- |
| `release/vX.Y.Z` | Library or CLI version delivery / ライブラリや CLI のバージョン配布 |
| `production` | Web application deployment from a verified main SHA / 検証済み SHA の Web アプリ本番配信 |
| `release/hotfix-*` | Urgent patch cut from the affected release baseline, with the fix propagated to main / 対象リリースから緊急修正を切り、修正を main にも反映 |

## Shared outbox

```mermaid
flowchart TD
  W["Workers / 子エージェント"]
  O["Shared JSONL outbox / 共有通知"]
  H["Git hooks / 担当範囲・署名のフック"]
  D["dev · Gitleaks + optional CI / Gitleaks 必須・簡易 CI 任意"]
  P["Orchestrator / 親セッション"]
  C["Candidate · Full CI and security / 候補の完全 CI とセキュリティ検査"]
  M["main"]
  R["release"]

  W -->|"declare or release scope / 作業範囲を宣言・解放"| O
  O -->|"scope and repair notices / 範囲と修正依頼を通知"| W
  O -->|"active scopes / 有効な宣言"| H
  H -->|"warn on overlap / 重複を警告"| W
  W -->|"direct push / 直 push"| D
  D -->|"batch changes / 変更をまとめる"| P
  P -->|"verify exact SHA / 候補 SHA を検証"| C
  C -->|"fails or needs revision / 失敗・要修正"| P
  P -->|"repair_requested / 修正を依頼"| O
  C -->|"parent promotes verified SHA / 親が検証済み SHA を昇格"| M
  M -->|"main_merged by parent / 親が昇格済み SHA を通知"| O
  M -->|"release from verified SHA / 検証済み SHA から切り出し"| R
```

### English

Each worker declares its files and directories in the shared outbox before
editing. All subscribers can see the declaration. At commit time the Git hook
compares staged paths and the worker's declared scope with active peer scopes.
Warnings name the worker and paths so the team can coordinate before pushing.

The main session sends `repair_requested` when a candidate fails a check or
needs changes to meet the task. The event names the responsible worker,
candidate SHA, and reason. Once both promotion checks pass and the SHA reaches
`main`, the main session broadcasts `main_merged`.

### 日本語

各子エージェントは、編集前に担当ファイルとディレクトリを共有 outbox に
宣言します。購読中の全員に通知が届きます。Git フックはコミット直前に、
ステージ済みのパスと自分の宣言を、ほかのエージェントの有効な宣言と
照合します。重複していれば相手とパスを警告し、push 前の調整に使えます。

候補がテストを通らなかったり、変更内容が目的に合わなかったりすると、
親セッションは担当者、候補 SHA、修正理由を `repair_requested` で通知します。
完全 CI とセキュリティ検査を通った SHA が `main` に入ったら、親が `main_merged` で全員に知らせます。

## Try it / 実行手順

```sh
npm run check:fast
node src/cli.mjs --upper --json Ada
```

The CLI prints / CLI の出力は `{"greeting":"HELLO, ADA!"}` です。

### Remote workers / リモート worker

See the [remote worker setup](docs/with_outbox.md#remote-workers--リモート-worker)
for the one-command launcher, SSH keys, and exe.dev setup.

1コマンドでの起動、SSH 鍵、exe.dev の設定は
[リモート worker の手順](docs/with_outbox.md#remote-workers--リモート-worker)を参照してください。

## Signed task history / タスク単位の署名付き履歴

Workers push straight to `dev`. The commit hook fills in `Agent-Id` and
`Task-Id` from the environment. The pre-push hook checks that the new commits
carry a valid signature from that worker's trusted fingerprint. Configure
Git commit signing in each checkout and configure the trusted worker and
orchestrator fingerprints where you verify them.

エージェントは `dev` に直 push します。コミットフックが環境変数から
`Agent-Id` と `Task-Id` を補い、push 前のフックが担当者の署名を照合します。
作業用チェックアウトで Git の署名を設定し、検証側には各担当者と親の
信頼する指紋を設定します。

```sh
git config --local agent-signers.formatter.fingerprint "$formatter_fingerprint"
git config --local commit.gpgSign true
git commit -S -m 'feat: support uppercase greetings'
anchor=$(git rev-parse HEAD)
# Stage a follow-up for the same task first.
git commit -S --fixup="$anchor"
```

For SSH signing, set `gpg.format=ssh`, `user.signingKey`, and
`gpg.ssh.allowedSignersFile` in the relevant checkouts. Configure
`agent-signers.main.fingerprint` for the orchestrator. The signed promotion
path uses `stage-squash` with one uniquely titled anchor per task in a batch.

SSH 署名を使う場合は、各チェックアウトに `gpg.format=ssh`、
`user.signingKey`、`gpg.ssh.allowedSignersFile` を設定します。親の鍵は
`agent-signers.main.fingerprint` で照合します。署名付きの昇格は
`stage-squash` を使い、各タスクに固有の件名の起点コミットを1つ用意します。

## Dev checks / dev の検査

Install Gitleaks and enable the repository hooks before pushing to `dev`.
The pre-push hook scans the complete outgoing commit range. GitHub runs the
Dev secrets workflow for every `dev` push. GitHub Push Protection is also
enabled on the public demo repository.

Gitleaks をインストールし、リポジトリのフックを有効にしてから `dev` に
push します。pre-push は push 対象のコミット範囲全体を検査します。GitHub
でも `dev` の push ごとに Dev secrets が走ります。この公開リポジトリでは
GitHub Push Protection も有効です。

Workers can request Fast CI explicitly. The scheduler checks `dev` every hour
and dispatches Fast CI when the current SHA has no matching dispatch run yet.
On a repository with direct `main` and no `dev` branch, it skips this check.
Full CI and promotion security remain the promotion gates.

エージェントは必要なときに簡易 CI を起動できます。毎時のジョブは現在の
`dev` SHA に対応する実行がまだない場合だけ起動します。`dev` がない構成では
このジョブをスキップします。昇格の条件は候補の
完全 CI とセキュリティ検査です。

```sh
gh workflow run fast.yml --ref dev
```

## Promote a batch / バッチの昇格

Follow the [outbox batch commands](docs/with_outbox.md#promote-a-batch--バッチの昇格)
or the [manual GitHub checks](docs/without_outbox.md#promote-the-verified-candidate).

[outbox を使う昇格手順](docs/with_outbox.md#promote-a-batch--バッチの昇格)と
[GitHub で確認して手動で昇格する手順](docs/without_outbox.md#promote-the-verified-candidate)を用意しています。

## Promotion security / 昇格前のセキュリティ検査

After Full CI, the trusted workflow on `main` scans the exact candidate with
Gitleaks and actionlint. For a squashed candidate, it also scans the pinned
`dev` history. Secrets in scan logs are redacted. The orchestrator checks that
the security run matches the candidate SHA and the corresponding Full CI run
attempt before promotion.

完全 CI の後で、`main` 側のワークフローが候補 SHA を Gitleaks と actionlint で
検査します。squash した場合は元の `dev` 履歴も対象です。ログ上の秘密値は
伏せます。親は昇格前に、検査が候補 SHA と完全 CI の実行試行に対応している
ことを確認します。

## Branch health and recovery / ブランチの健全性と復帰

Collect the current remote heads and record their matching check results.
For direct `main`, use the last passing SHA as the recovery reference as soon
as a failure is confirmed. Revert the offending change with a new commit when
that is the fastest safe recovery, then verify the new head before delivery.

リモートの現在の SHA と、それに対応する検査結果を記録します。直 push の
`main` で失敗を確認したら、最後に通った SHA を復帰の基準にします。原因の変更を
打ち消すのが早ければ revert をコミットし、配信は新しい HEAD の検証後に行います。

```sh
node experiments/agent_health.mjs watch 60
# From a second terminal using the same outbox / 同じ outbox を使う別端末
node experiments/agent_health.mjs report 24 120
```

The report separates passing, failing, unchecked, and unobserved intervals.
It carries each observation forward for at most the max-gap argument in
seconds. Recovery is elapsed time from the first observed failure to the
next passing check, with any still-open recovery shown separately. These
are sampled branch health measurements. An unchecked `dev` SHA and a gap in
observation have their own totals.

レポートは正常・失敗・未検査・未観測の時間を分けます。観測値を引き継ぐ上限は
第2引数の秒数です。復帰時間は最初に失敗を観測してから次の正常確認までで、
復帰待ちの時間も別に表示します。任意 CI がまだ走っていない `dev` と観測の
空白は別々に集計します。

## Live agent demo / 実エージェントでの実演

See the [Codex and Claude Code relay](docs/with_outbox.md#live-agent-demo--実エージェントでの実演).

[Codex と Claude Code の実演手順](docs/with_outbox.md#live-agent-demo--実エージェントでの実演)を参照してください。
