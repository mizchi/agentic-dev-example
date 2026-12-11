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

Use Node.js 24, npm, and the pinned [`mizchi/outbox` binary](https://github.com/mizchi/outbox/releases/tag/v0.1.0).

Node.js 24、npm と、バージョンを固定した `mizchi/outbox` バイナリを使います。

```sh
mkdir -p "$HOME/.local/bin"
sh experiments/install_outbox.sh "$HOME/.local/bin/outbox"
export OUTBOX_BIN="$HOME/.local/bin/outbox"
npm run check:full
node src/cli.mjs --upper --json Ada
```

The CLI prints / CLI の出力は `{"greeting":"HELLO, ADA!"}` です。

Create one outbox outside the clone. Give each worker a distinct ID. On the
outbox host, give every agent process the same absolute path. The commit hook
is opt-in and emits advisory warnings.

outbox は clone の外に一つ作ります。同じホスト上のエージェントには同じ絶対パスを
渡し、`AGENT_ID` は担当ごとに変えます。コミットフックは有効化した clone で警告を出します。

```sh
export AGENT_OUTBOX=$(mktemp -d)
export AGENT_ID=formatter
export AGENT_TASK=uppercase_greeting
git config --local core.hooksPath .githooks
node experiments/agent_events.mjs declare src/format.mjs test/unit/format.test.mjs
```

Use a trailing `/` for a directory scope, such as `src/`. Run `watch` in a
second terminal with the same `AGENT_OUTBOX`. It replays existing notifications
and streams new JSONL events. Publish `release` to close your scope.

ディレクトリは `src/` のように末尾にスラッシュを付けます。同じ
`AGENT_OUTBOX` を指定した別端末で `watch` を起動すると、既存の通知と新着を
読めます。作業が終わったら `release` で範囲を解放します。

```sh
# Subscriber terminal / 購読する端末
node experiments/agent_events.mjs watch

# Worker terminal, when done / 作業担当の端末で、作業終了時
node experiments/agent_events.mjs release
```

Scopes expire after **15 minutes without recorded work**. Run `watch --worktree`
in the worker's checkout with its `AGENT_ID` to record edits inside the scope.
In-scope commits also record work. Use `activity` while doing work that leaves
files unchanged. An idle subscriber does not extend the timeout. If a scope
has expired, declare it again before resuming.

担当範囲は**最後の作業記録から15分**で解放されます。作業担当のチェックアウトで
`AGENT_ID` を指定して `watch --worktree` を動かすと、範囲内の編集を記録します。
範囲内のコミット操作も記録されます。ファイルを変更しない作業は `activity` で
記録できます。購読したまま待機している間は期限が延びません。期限が切れた後は
作業の再開前に改めて宣言します。

```sh
node experiments/agent_events.mjs declare --timeout 30m src/
node experiments/agent_events.mjs watch --worktree
# From the worker's other terminal, during work with no file edits
node experiments/agent_events.mjs activity
```

The main session uses the inspected candidate's full SHA and can add a CI run
URL as the final argument. This example uses the earlier failing candidate.

親セッションは検証した候補の完全な SHA を指定し、必要に応じて最後の引数に
CI 実行 URL を渡します。例では以前失敗した候補を使います。

```sh
candidate_sha=6a383b05ca2c4a92305f3c9a96be3a049d101d10
AGENT_ID=main node experiments/agent_events.mjs repair \
  formatter "$candidate_sha" 'Keep the JSON key lowercase when both flags are used.' \
  https://github.com/mizchi/agentic-dev-example/actions/runs/48746856563
```

### Remote workers / リモート worker

Keep the JSONL journals on the orchestrator host. A worker on another machine,
such as an exe.dev VM, uses the same CLI and hooks through SSH. Register a
dedicated worker public key in the outbox host's `authorized_keys` with a forced
command. Use absolute paths for the installed `outbox` binary and the journal.
The orchestrator manages the binary and authorization settings.

JSONL はオーケストレーターのホストに置きます。exe.dev など別のマシンの worker も
SSH 経由で同じ CLI とフックを使えます。outbox ホストの `authorized_keys` に
worker 専用の公開鍵と強制コマンドを設定します。バイナリとジャーナルは絶対パスで
指定し、バイナリと認可設定はオーケストレーターが管理します。

```text
restrict,command="/usr/local/bin/outbox serve /srv/outbox exe-worker-1 scope_declared scope_activity scope_released" ssh-ed25519 WORKER_PUBLIC_KEY
```

On the worker, configure an SSH alias such as `team-outbox` with the outbox
host, login account and dedicated private key (`IdentityFile` and
`IdentitiesOnly yes`). Verify the host key before starting the worker.

worker 側の SSH 設定では、例えば `team-outbox` にホスト、ログインユーザー、
専用鍵（`IdentityFile` と `IdentitiesOnly yes`）を指定します。起動前にホスト鍵を確認します。

```sh
export AGENT_OUTBOX_SSH=team-outbox
export AGENT_ID=exe-worker-1
printf '%s\n' '{"op":"snapshot"}' | "${OUTBOX_BIN:-outbox}" ssh "$AGENT_OUTBOX_SSH"
node experiments/agent_events.mjs declare src/
node experiments/agent_events.mjs watch --worktree
```

For exe.dev, SSH into an existing VM and run the same commands in the
checkout. The snapshot is a connection test and only needs `outbox` and
OpenSSH. The repository hooks and agent commands use the Node.js setup above.
[exe.dev SSH destinations](https://exe.dev/docs/api).

exe.dev では既存 VM に SSH で入り、チェックアウトで同じコマンドを実行します。
接続確認の `snapshot` は `outbox` と OpenSSH だけで動きます。リポジトリの
フックとエージェント用 CLI は前述の Node.js 環境を使います。

The key selects the writer and the event types it may publish. The outbox
host stamps each event and evaluates the time used by scope expiry. Restarting
a subscription replays the journal, so consumers that resume should keep track
of event IDs. See the [outbox protocol](https://github.com/mizchi/outbox#protocol-and-storage).
When migrating, stop the old publishers, keep the journal directory, and
update the SSH forced commands to use the new binary.

書き込み元と発行可能なイベント種別は公開鍵の設定で決まります。イベントの時刻と
範囲の期限判定には outbox ホストの時計を使います。購読を再起動すると履歴が再送
されるため、処理を再開する側はイベント ID を記録して重複を判別できます。
移行時は旧 publisher を停止し、既存のディレクトリを使い続けた上で、
SSH の強制コマンドを新しいバイナリに差し替えます。
[outbox のプロトコル](https://github.com/mizchi/outbox#protocol-and-storage)も参照してください。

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

With GitHub CLI authenticated, the main session can pin the current `dev` SHA,
inspect its Full CI result, and promote it after reviewing the candidate.
Choose a new batch name when selecting a new candidate after a repair.

GitHub CLI にログインした親セッションは、`dev` の SHA を候補として固定し、
完全 CI の結果と変更内容を確認してから昇格できます。修正後の SHA を候補に
する場合は、新しいバッチ名を使います。

```sh
export AGENT_ID=main
node experiments/agent_batch.mjs stage-squash batch_001
node experiments/agent_batch.mjs status batch_001
node experiments/agent_batch.mjs promote batch_001
```

`stage-squash` signs the new task commits, verifies that their tree matches the
pinned `dev` tree, and records `Dev-Through` for the next batch. Use `stage`
for the original prototype history. `promote` verifies the exact Full CI run
and the observed `main` ref before pushing. The `main_merged` event includes `batch_to_main_ms` from candidate
selection to remote confirmation. When the matching Fast CI run is available,
`dev_run_to_main_ms` starts at that run's creation time on GitHub.

`stage-squash` はタスク単位で親が署名し直し、固定した `dev` とファイル内容が
一致することを確認して `Dev-Through` を次回用に記録します。元のプロトタイプ
の履歴をそのまま昇格する場合は `stage` が使えます。`promote` は候補と同じ
SHA の完全 CI と `main` の更新前の SHA を確認します。
`main_merged` に候補選択から昇格確認までの `batch_to_main_ms` が入ります。
同じ SHA の Fast CI 実行があれば、GitHub がその実行を作成した時刻からの
`dev_run_to_main_ms` も記録します。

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

With the Codex and Claude Code CLIs signed in, run the relay with a shared outbox.
It forwards notices to both subprocesses and records acknowledgments in
`receipts.jsonl`. After `ARMED`, declare scopes, request repairs, or promote a
verified `dev` candidate using [AGENTS.md](AGENTS.md). The relay exits after the
first promotion or a two-minute timeout.

Codex と Claude Code の CLI にログインした状態で、共有 outbox を指定して
起動します。通知は両方の子プロセスに届き、受領結果は `receipts.jsonl` に
残ります。 `ARMED` の後で作業範囲の宣言、修正依頼、検証済み候補の昇格を
試せます。最初の昇格か2分のタイムアウトで終了します。

```sh
node experiments/agent_outbox.mjs "$AGENT_OUTBOX"
```

When `agent_batch.mjs promote` publishes the event, run the relay with
`--relay-only`. `agent_batch.mjs promote` で昇格する場合は、relay に
`--relay-only` を付けます。
