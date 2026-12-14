# Without outbox

[日本語](without_outbox_ja.md)

The standard `dev → candidate → main` workflow uses Git and GitHub Actions. Agree on each worker's
file scope before editing in the team's existing chat or issue. Use that same
channel for repair requests and promotion notices.

## Publish a worker change

In a clean worker checkout, configure [commit signing and the trusted
fingerprint](../README.md#signed-task-history).
Install Gitleaks. Start from the latest `dev` and record its SHA.

```sh
unset AGENT_OUTBOX AGENT_OUTBOX_SSH AGENT_ID AGENT_TASK
git config --local core.hooksPath .githooks
git fetch origin
git switch --detach origin/dev
base=$(git rev-parse HEAD)
```

For example, the worker `formatter` takes task `uppercase_greeting` in
`src/format.mjs` and `test/unit/format.test.mjs`. Share that scope and the
base SHA with the team. After editing, run the fast checks and sign the
commit with its task metadata.

```sh
npm run check:fast &&
  git add src/format.mjs test/unit/format.test.mjs &&
  git commit -S -m 'feat: support uppercase greetings' \
    --trailer 'Agent-Id: formatter' --trailer 'Task-Id: uppercase_greeting'
```

Pass the worker ID to the push hook so it checks the signer and the outgoing
`dev` range. If the lease is stale, fetch, rebase and re-sign unpublished
commits on the new `origin/dev`, rerun the checks, then use the new base SHA.

```sh
git merge-base --is-ancestor "$base" HEAD &&
  AGENT_ID=formatter git push --force-with-lease="refs/heads/dev:$base" origin HEAD:refs/heads/dev
```

Report the pushed SHA and check results to the orchestrator. The team handles
scope overlap in its chosen channel. See [Git's explicit lease semantics](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-lease).

## Promote the verified candidate

In the orchestrator checkout, authenticate GitHub CLI and fetch the current
refs. Record the starting `main` SHA and the selected `dev` SHA. Choose a fresh
candidate branch name. The fast-forward path requires the recorded `main` SHA
to be an ancestor of the selected `dev` SHA. If the histories have diverged
after task squashing, use the batch procedure. [Squash-aware promotion](with_outbox.md#promote-a-batch)

```sh
git fetch origin
before=$(git rev-parse origin/main)
candidate=$(git rev-parse origin/dev)
candidate_ref=refs/heads/candidate/manual_001

gh run list --workflow dev_secrets.yml --branch dev --commit "$candidate" \
  --event push --limit 1 --json headSha,status,conclusion,url
```

Wait for the Gitleaks run to succeed for the selected SHA. Publish that SHA
to a new candidate branch.

```sh
git merge-base --is-ancestor "$before" "$candidate" &&
  git push --force-with-lease="$candidate_ref:" origin "$candidate:$candidate_ref"
```

Review the candidate and match both successful workflow runs. First confirm
Full CI for the candidate branch and exact SHA. Then find the security run
whose title is `Security FULL_RUN_ID.ATTEMPT @ CANDIDATE_SHA` and whose
`headSha` is the recorded `before` SHA. Use the run ID and attempt from the
successful Full CI run. [GitHub CLI run filters](https://cli.github.com/manual/gh_run_list)

```sh
gh run list --workflow full.yml --branch "${candidate_ref#refs/heads/}" \
  --commit "$candidate" --event push --limit 1 \
  --json databaseId,attempt,headSha,status,conclusion,url
gh run list --workflow promotion_security.yml --commit "$before" \
  --event workflow_run --limit 100 \
  --json displayTitle,headSha,status,conclusion,url
```

If a check fails, send the worker the candidate SHA, the check URL, and the
requested fix in the team channel. After the repair reaches `dev`, select a
fresh candidate. Once both matching runs pass, push the inspected SHA and
confirm that the remote points to it.

```sh
test "$(git ls-remote --exit-code origin "$candidate_ref" | cut -f 1)" = "$candidate" &&
  git merge-base --is-ancestor "$before" "$candidate" &&
  git push --force-with-lease="refs/heads/main:$before" origin "$candidate:refs/heads/main" &&
  test "$(git ls-remote --exit-code origin refs/heads/main | cut -f 1)" = "$candidate"
```

Send the verified `main` SHA and both check URLs to the team. The sample's
Full CI installs outbox to run its integration tests. The coordination steps
above use Git, GitHub, and the team's channel.
