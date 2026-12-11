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

## Shared outbox

```mermaid
flowchart TD
  W["Workers / 子エージェント"]
  O["Shared JSONL outbox / 共有通知"]
  H["Git hooks / 担当範囲・署名のフック"]
  D["dev · Optional fast CI / 任意の簡易 CI"]
  P["Orchestrator / 親セッション"]
  C["Candidate · Full CI / 候補の完全 CI"]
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
candidate SHA, and reason. Once full CI passes and the same SHA reaches
`main`, the main session broadcasts `main_merged`.

### 日本語

各子エージェントは、編集前に担当ファイルとディレクトリを共有 outbox に
宣言します。購読中の全員に通知が届きます。Git フックはコミット直前に、
ステージ済みのパスと自分の宣言を、ほかのエージェントの有効な宣言と
照合します。重複していれば相手とパスを警告し、push 前の調整に使えます。

候補がテストを通らなかったり、変更内容が目的に合わなかったりすると、
親セッションは担当者、候補 SHA、修正理由を `repair_requested` で通知します。
完全 CI を通った SHA が `main` に入ったら、親が `main_merged` で全員に知らせます。

## Try it / 実行手順

With Node.js 24 and npm / Node.js 24 と npm で実行します。

```sh
npm run check:full
node src/cli.mjs --upper --json Ada
```

The CLI prints / CLI の出力は `{"greeting":"HELLO, ADA!"}` です。

Create one outbox outside the clone. Pass its same absolute path to every agent
process, and give each worker a distinct ID. The commit hook is opt-in and emits
advisory warnings.

outbox は clone の外に一つ作り、同じ絶対パスを全エージェントに渡します。
`AGENT_ID` は担当ごとに変えます。コミットフックは有効化した clone で警告を出します。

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

## Optional dev checks / 任意の dev 検査

Workers can request Fast CI explicitly. The scheduler checks `dev` every hour
and dispatches Fast CI when the current SHA has no matching dispatch run yet.
Full CI on the candidate remains the promotion gate.

エージェントは必要なときに簡易 CI を起動できます。毎時のジョブは現在の
`dev` SHA に対応する実行がまだない場合だけ起動します。昇格の条件は候補の
完全 CI です。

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
