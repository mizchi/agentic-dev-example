# outbox を使わない例

[English](without_outbox.md)

`dev → candidate → main` の基本手順では Git と GitHub Actions を使います。担当範囲の
合意、修正依頼、昇格済み SHA の共有には、既存のチャットや Issue を使います。

## 作業内容を dev に push する

作業用チェックアウトに未コミットの変更がない状態で、
[コミット署名と信頼する鍵の指紋](../README.ja.md#タスク単位の署名付き履歴)を設定します。
Gitleaks をインストールし、最新の `dev` から作業を始め、その SHA を記録します。

```sh
unset AGENT_OUTBOX AGENT_OUTBOX_SSH AGENT_ID AGENT_TASK
git config --local core.hooksPath .githooks
git fetch origin
git switch --detach origin/dev
base=$(git rev-parse HEAD)
```

この例では、worker `formatter` がタスク `uppercase_greeting` を担当し、
`src/format.mjs` と `test/unit/format.test.mjs` を編集します。チームに担当範囲と
起点の SHA を共有します。編集後に簡易チェックを実行し、タスク情報を付けて署名付きで
コミットします。

```sh
npm run check:fast &&
  git add src/format.mjs test/unit/format.test.mjs &&
  git commit -S -m 'feat: support uppercase greetings' \
    --trailer 'Agent-Id: formatter' --trailer 'Task-Id: uppercase_greeting'
```

push フックに worker ID を渡し、署名と `dev` に追加するコミット範囲を検査します。
リースが古くなっていたら fetch し、未公開のコミットを新しい `origin/dev` に
rebase して署名し直します。チェックを再実行し、新しい起点の SHA で push します。

```sh
git merge-base --is-ancestor "$base" HEAD &&
  AGENT_ID=formatter git push --force-with-lease="refs/heads/dev:$base" origin HEAD:refs/heads/dev
```

push した SHA とチェック結果を親に知らせます。担当範囲が重複していたら、
チームの連絡先で調整します。
[Git の明示的なリースの仕様](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-lease)

## 検証済みの候補を昇格する

親のチェックアウトで GitHub CLI にログインし、最新の参照を取得します。
昇格前の `main` と、候補に選んだ `dev` の SHA を記録し、未使用の候補ブランチ名を
選びます。fast-forward で昇格するには、記録した `main` が選んだ `dev` SHA の
祖先である必要があります。squash 後に履歴が分岐している場合はバッチ手順を使います。
[squash に対応する昇格手順](with_outbox_ja.md#バッチの昇格)

```sh
git fetch origin
before=$(git rev-parse origin/main)
candidate=$(git rev-parse origin/dev)
candidate_ref=refs/heads/candidate/manual_001

gh run list --workflow dev_secrets.yml --branch dev --commit "$candidate" \
  --event push --limit 1 --json headSha,status,conclusion,url
```

選んだ SHA の Gitleaks 検査が通ったら、その SHA を新しい候補ブランチに push します。

```sh
git merge-base --is-ancestor "$before" "$candidate" &&
  git push --force-with-lease="$candidate_ref:" origin "$candidate:$candidate_ref"
```

候補の内容をレビューし、対応する2つのワークフローの成功を確認します。
まず候補のブランチと SHA に一致する Full CI を探します。次に、実行タイトルが
`Security FULL_RUN_ID.ATTEMPT @ CANDIDATE_SHA` で、`headSha` が記録した
`before` の SHA と一致するセキュリティ検査を探します。実行 ID と試行番号は
成功した Full CI のものを指定します。
[GitHub CLI の実行フィルター](https://cli.github.com/manual/gh_run_list)

```sh
gh run list --workflow full.yml --branch "${candidate_ref#refs/heads/}" \
  --commit "$candidate" --event push --limit 1 \
  --json databaseId,attempt,headSha,status,conclusion,url
gh run list --workflow promotion_security.yml --commit "$before" \
  --event workflow_run --limit 100 \
  --json displayTitle,headSha,status,conclusion,url
```

検査が失敗したら、候補 SHA、検査 URL、修正してほしい内容をチームの連絡先で
担当 worker に知らせます。修正が `dev` に入ったら新しい候補を選びます。
対応する2つの検査が通ったら、確認した SHA を push し、リモートの `main` が
その SHA を指すことを確認します。

```sh
test "$(git ls-remote --exit-code origin "$candidate_ref" | cut -f 1)" = "$candidate" &&
  git merge-base --is-ancestor "$before" "$candidate" &&
  git push --force-with-lease="refs/heads/main:$before" origin "$candidate:refs/heads/main" &&
  test "$(git ls-remote --exit-code origin refs/heads/main | cut -f 1)" = "$candidate"
```

検証済みの `main` の SHA と両方の検査 URL をチームに共有します。
サンプルの Full CI は結合テスト用に outbox をインストールします。上の連携手順は
Git、GitHub、チームの連絡先だけで実行できます。
