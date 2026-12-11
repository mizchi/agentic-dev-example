# outbox を使う例

[English](with_outbox.md)

共有 JSONL で担当範囲、修正依頼、`main` への昇格を通知します。
各コマンドはリポジトリのルートから実行し、親と worker で同じジャーナルを使います。
[署名と push のルール](../AGENTS.md)に従ってください。

## 実行手順

Node.js 24、npm と、バージョンを固定した [`mizchi/outbox` バイナリ](https://github.com/mizchi/outbox/releases/tag/v0.1.0)を使います。

```sh
mkdir -p "$HOME/.local/bin"
sh experiments/install_outbox.sh "$HOME/.local/bin/outbox"
export OUTBOX_BIN="$HOME/.local/bin/outbox"
npm run check:full
node src/cli.mjs --upper --json Ada
```

CLI の出力は `{"greeting":"HELLO, ADA!"}` です。

outbox は clone の外に一つ作ります。同じホスト上のエージェントには同じ絶対パスを
渡し、`AGENT_ID` は担当ごとに変えます。コミットフックは有効化した clone で警告を出します。

```sh
export AGENT_OUTBOX=$(mktemp -d)
printf '%s\n' "$AGENT_OUTBOX"
export AGENT_ID=formatter
export AGENT_TASK=uppercase_greeting
git config --local core.hooksPath .githooks
node experiments/agent_events.mjs declare src/format.mjs test/unit/format.test.mjs
```

ディレクトリは `src/` のように末尾にスラッシュを付けます。表示されたパスを
`AGENT_OUTBOX` に設定した別端末で `watch` を起動すると、既存の通知と新着を
読めます。作業が終わったら `release` で範囲を解放します。

```sh
# 購読する端末
node experiments/agent_events.mjs watch

# 作業担当の端末で、作業終了時
node experiments/agent_events.mjs release
```

担当範囲は**最後の作業記録から15分**で解放されます。作業担当のチェックアウトで
`AGENT_ID` を指定して `watch --worktree` を動かすと、範囲内の編集を記録します。
範囲内のコミット操作も記録されます。ファイルを変更しない作業は `activity` で
記録できます。購読したまま待機している間は期限が延びません。期限が切れた後は
作業の再開前に改めて宣言します。

```sh
node experiments/agent_events.mjs declare --timeout 30m src/
node experiments/agent_events.mjs watch --worktree
# ファイルを変更しない作業中に、作業担当の別端末で実行
node experiments/agent_events.mjs activity
```

親セッションは検証した候補の完全な SHA を指定し、必要に応じて最後の引数に
CI 実行 URL を渡します。例では以前失敗した候補を使います。

```sh
candidate_sha=6a383b05ca2c4a92305f3c9a96be3a049d101d10
AGENT_ID=main node experiments/agent_events.mjs repair \
  formatter "$candidate_sha" 'Keep the JSON key lowercase when both flags are used.' \
  https://github.com/mizchi/agentic-dev-example/actions/runs/48746856563
```

## リモート worker

JSONL はオーケストレーターのホストに置きます。exe.dev など別のマシンの worker も
SSH 経由で同じ CLI とフックを使えます。outbox ホストの `authorized_keys` に
worker 専用の公開鍵と強制コマンドを設定します。バイナリとジャーナルは絶対パスで
指定し、バイナリと認可設定はオーケストレーターが管理します。

```text
restrict,command="/usr/local/bin/outbox serve /srv/outbox exe-worker-1 scope_declared scope_activity scope_released" ssh-ed25519 WORKER_PUBLIC_KEY
```

worker 側の SSH 設定では、例えば `team-outbox` にホスト、ログインユーザー、
専用鍵（`IdentityFile` と `IdentitiesOnly yes`）を指定します。起動前にホスト鍵を確認します。

```sh
npm run worker -- team-outbox exe-worker-1 parser src/ -- codex
```

exe.dev では既存 VM のチェックアウトでこの一行を実行します。タスク `parser` の
担当範囲を `src/` として宣言し、変更と通知を購読します。エージェントには
Git フック用の設定を渡し、終了時に担当範囲を解放します。`codex` は使う
エージェントのコマンドに差し替えられます。
[exe.dev の SSH 接続先](https://exe.dev/docs/api)

書き込み元と発行可能なイベント種別は公開鍵の設定で決まります。イベントの時刻と
範囲の期限判定には outbox ホストの時計を使います。購読を再起動すると履歴が再送
されるため、処理を再開する側はイベント ID を記録して重複を判別できます。
移行時は旧 publisher を停止し、既存のディレクトリを使い続けた上で、
SSH の強制コマンドを新しいバイナリに差し替えます。
[outbox のプロトコル](https://github.com/mizchi/outbox#protocol-and-storage)も参照してください。

## バッチの昇格

GitHub CLI にログインした親セッションは、`dev` の SHA を候補として固定し、
完全 CI の結果と変更内容を確認してから昇格できます。修正後の SHA を候補に
する場合は、新しいバッチ名を使います。

```sh
# 親のチェックアウトで、同じ AGENT_OUTBOX を設定して実行
export AGENT_ID=main
node experiments/agent_batch.mjs stage-squash batch_001
node experiments/agent_batch.mjs status batch_001
node experiments/agent_batch.mjs promote batch_001
```

`stage-squash` はタスク単位で親が署名し直し、固定した `dev` とファイル内容が
一致することを確認して `Dev-Through` を次回用に記録します。元のプロトタイプ
の履歴をそのまま昇格する場合は `stage` が使えます。`promote` は候補と同じ
SHA の完全 CI と対応するセキュリティ検査、`main` の更新前の SHA を確認します。
`main_merged` に候補選択から昇格確認までの `batch_to_main_ms` が入ります。
同じ SHA の Fast CI 実行があれば、GitHub がその実行を作成した時刻からの
`dev_run_to_main_ms` も記録します。

## 実エージェントでの実演

Codex と Claude Code の CLI にログインした状態で、共有 outbox を指定して
起動します。通知は両方の子プロセスに届き、受領結果は `receipts.jsonl` に
残ります。`ARMED` の後、[運用ルール](../AGENTS.md)に沿って作業範囲の宣言、
修正依頼、検証済み候補の昇格を試せます。最初の昇格か2分のタイムアウトで終了します。

```sh
node experiments/agent_outbox.mjs "$AGENT_OUTBOX"
```

`agent_batch.mjs promote` で昇格する場合は、relay に
`--relay-only` を付けます。

## Pi Durable

同じ SSH 設定で、`worker_received` を発行できる鍵を使います。
worker は受領状態を SQLite に保存します。
[Pi Durable の実験手順](../experiments/pi_durable/README.md)で再起動を検証できます。

```sh
npm run pi-worker -- team-outbox
```
