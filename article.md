# エージェントチームを GitHub Actions の前段に置く

agda-oxcide を AI と開発していて、直 push のテンポがかなり良かったので、複数のエージェントが同時に書くための小さいリポジトリを作りました。

## ブランチの役割

作業側の `dev` は複数のエージェントが書き込みます。

`main` に進める変更の単位とタイミングは、専任のオーケストレーターが決めます。

| ブランチ | 誰が書くか | 何を確認するか |
| --- | --- | --- |
| `dev` | 作業エージェントが直 push | 構文 lint とユニットテスト |
| `main` | オーケストレーター | バッチの候補 SHA に完全 CI をかけてから昇格 |
| `release/vX.Y.Z` | リリース担当（この実験ではオーケストレーター） | 検証済みの `main` の SHA から切り出し |

GitHub Actions の前段に置くのは、変更を集め、境界で壊れたときに誰が何を直すかを決めるエージェントチームです。

```text
workers ──push──> dev ──batch──> orchestrator ──snapshot──> candidate/greeting
                     Fast CI           ▲                         │
                                       │   fix + regression      │ Full CI
                                       └──────── failure ───────┤
                                                                │ success
                                                                ▼
                                                               main ──> release/v0.1.0
```

`candidate/<batch>` は Actions に候補を渡すための一時 ref です。

実演の `candidate/greeting` は履歴をたどれるように残しています。

外側の runner を常駐させるなら、`dev` の push イベントを集約するか、一定間隔で HEAD を比較して、変化があった分を次のバッチに渡せます。この実演では、作業エージェントから push の報告が届いたところでオーケストレーターが `dev` を fetch して、バッチを閉じました。

## 直 push と lease

各エージェントは別の clone で `dev` の SHA を `base` として控え、そこで作業を始めます。

```sh
git fetch origin dev
base=$(git rev-parse origin/dev)
git switch --detach "$base"
```

変更をコミットし、`npm run check:fast` が通ったら、その SHA を明示した lease 付きで push します。

```sh
git merge-base --is-ancestor "$base" HEAD &&
  git push --force-with-lease="refs/heads/dev:$base" origin HEAD:refs/heads/dev
```

`merge-base` は手元のコミットに既存の履歴が含まれることを確認し、lease はリモートが観測時の SHA を指したままであることを確認します。

fetch が裏で走っても、今回の期待値は `base` に固定されています。 [git-push のマニュアル](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-leaserefnameexpect)

この組み合わせだと push は fast-forward になります。

自分が欲しかったのは、変更をすぐに渡せて、前提が変わったらその場で分かることでした。

## 実験台

サンプルは、名前を渡すと挨拶を返す Node.js 24 の CLI です。依存パッケージはありません。

```sh
git clone https://github.com/mizchi/agentic-dev-example.git
cd agentic-dev-example
npm run check:fast
npm run check:full
node src/cli.mjs --upper --json Ada
```

`--upper` で挨拶を大文字にし、`--json` で `greeting` フィールドに入れます。両方指定した最終版の出力は `{"greeting":"HELLO, ADA!"}` です。

実演では [AGENTS.md](AGENTS.md) を読んだサブエージェント二人に、大文字化と JSON 出力をそれぞれ渡しました。担当ファイルとユニットテストが重ならないように割り、同じ開始 SHA から作業を始めました。

大文字化の [`6a91147`](https://github.com/mizchi/agentic-dev-example/commit/6a91147) が先に入り、JSON 担当の最初の push は古い lease のため拒否されました。

```text
! [rejected] HEAD -> dev (stale info)
```

JSON 担当は `dev` を fetch して、自分の未公開コミットだけを rebase し、構文チェックと単体テスト4件をやり直しました。

```sh
old_base=$base
git fetch origin dev &&
  base=$(git rev-parse origin/dev) &&
  git merge-base --is-ancestor "$old_base" "$base" &&
  git rebase --onto "$base" "$old_base" &&
  npm run check:fast
```

ここまで通ったら、新しい `base` を使って同じ lease 付き push を実行します。

2 回目の push で [`47fe81a`](https://github.com/mizchi/agentic-dev-example/commit/47fe81a) が入り、先に push された大文字化のコミットも履歴に残りました。

## バッチの統合テスト

2 人とも、いまの CLI が JSON を作ったあとで大文字化する点を報告していました。そこでオーケストレーターが、両方のオプションを実際の CLI に渡すテストを追加して [`6a383b0`](https://github.com/mizchi/agentic-dev-example/commit/6a383b0) を候補にしました。

同じ SHA でも [`dev` の Fast CI](https://github.com/mizchi/agentic-dev-example/actions/runs/48746853290) は成功し、[`candidate/greeting` の Full CI](https://github.com/mizchi/agentic-dev-example/actions/runs/48746856563) で落ちました。

```diff
- { greeting: 'HELLO, ADA!' }
+ { GREETING: 'HELLO, ADA!' }
```

組み合わせの失敗だけを手元で追うなら、公開済みのコミットを checkout できます。作業中の変更がない clone で実行します。

```sh
git switch --detach 6a383b0
npm run check:fast         # 成功
npm run test:integration  # JSON のキーが変わって失敗
git switch main
```

## main への昇格

オーケストレーターは CI のログを添えて、CLI の処理順を直すタスクを 3 人目に渡しました。回帰テストは残した状態で、作業エージェントは修正を `dev` に push します。

次の候補を作る時点で `dev` と `main` の SHA を控えます。GitHub に書き込みできる clone で `gh auth login` と `gh auth setup-git` を済ませておくと、次の手順で実行できます。

```sh
git fetch origin main dev
expected_main=$(git rev-parse origin/main)
candidate=$(git rev-parse origin/dev)
branch=candidate/greeting
git push origin "${candidate}:refs/heads/${branch}"
```

Actions の完了後に、チェックした SHA と push する SHA を揃えます。待ち時間に `dev` が進んだ場合、その分は次のバッチに回せます。

```sh
result=$(gh run list --workflow full.yml --branch "$branch" \
  --commit "$candidate" --event push --limit 1 --json status,conclusion \
  --jq '.[0] | select(.status == "completed") | .conclusion')

test "$result" = success &&
  git merge-base --is-ancestor "$expected_main" "$candidate" &&
  git push --force-with-lease="refs/heads/main:$expected_main" \
    origin "${candidate}:refs/heads/main"
```

`result` が空のときは候補の実行がまだ見えていないか完了待ちです。失敗したら `gh run view <run-id> --log-failed` でログを読み、修正と再検証に戻ります。

実演では修正の [`a8812e1`](https://github.com/mizchi/agentic-dev-example/commit/a8812e1) で単体テスト4件と統合テスト2件が通り、[候補の CI](https://github.com/mizchi/agentic-dev-example/actions/runs/48747063570) を確認して同じ SHA を `main` に進めました。

## リリース

[`main` の CI](https://github.com/mizchi/agentic-dev-example/actions/runs/48747119549) が通った SHA を指定して、`release/v0.1.0` を切りました。

空の lease は、新しいブランチとして作成するときに使えます。

```sh
release_sha=a8812e1964a3deed153338d10a5a80115368e0d4
git push --force-with-lease=refs/heads/release/v0.1.0: \
  origin "${release_sha}:refs/heads/release/v0.1.0"
```

[リリースブランチの Full CI](https://github.com/mizchi/agentic-dev-example/actions/runs/48747182733) でも同じ SHA が通りました。

## 実演の範囲

実装開始時の [`5da0991`](https://github.com/mizchi/agentic-dev-example/commit/5da0991) には、基本の挨拶、[Fast CI](.github/workflows/fast.yml)、[Full CI](.github/workflows/full.yml) が入っています。自分で push の競合を再現する場合は、書き込み可能な空の GitHub リポジトリを用意します。下の `OWNER/REPO` をそのリポジトリに置き換え、このサンプルの clone から初期コミットを送ります。

```sh
git remote add replay https://github.com/OWNER/REPO.git
git push replay 5da0991:refs/heads/main
git push replay 5da0991:refs/heads/dev
```

新しいリポジトリを二つのディレクトリに clone し、両方が最初の `base` から作業を始めたところで、先に片方だけ push すると競合を追えます。

手元は macOS の Node.js 24.24、Git 2.56、GitHub CLI 2.105、Actions は Ubuntu です。作業は二つを並行で始め、最初の push の順番を制御して競合を再現しました。

今回の各エージェントは同じ GitHub アカウントで書き込み、ブランチごとの担当は `AGENTS.md` とタスク指示で分けています。書き込み権限を分ける運用なら、`main` と `release/*` を更新できる資格情報はオーケストレーター側に置きます。

次に試すなら、`dev` を開けたまま候補の CI を回し続けて、どのくらいの間隔でバッチを切ると待ち時間と手戻りが減るかを見たいです。
