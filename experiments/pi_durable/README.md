# Pi Durable worker experiment

Run from the repository root with Docker, OpenSSH's `ssh-keygen`, and ripgrep.
Set `DOCKER_CONTEXT` if the daemon uses a named context.

```sh
sh experiments/pi_durable/smoke.sh
```

The script creates an internal Docker network and starts two containers.
The outbox container hosts the JSONL journal and OpenSSH. The image installs the
pinned [`mizchi/outbox` binary](https://github.com/mizchi/outbox/releases/tag/v0.1.0).
The worker container
receives a targeted repair request using the existing SSH adapter. It writes
an entry to a Pi Durable conversation with the event ID as `requestId`.
Pi Durable saves its SQLite database on a volume used only by the worker.
The smoke test kills the worker before it sends a receipt, starts a replacement
with the same volume, and asserts that replay reused the same submission ID
with exactly one transcript entry. The replacement publishes a receipt over
SSH, which the test checks in the original outbox.

Pi Durable 1.9.1 runs with an empty model registry. The test covers durable
inbound delivery and an interrupted acknowledgment. The acknowledgment is
an independent SSH publish, so the experiment only checks the interruption
point before that publish. A retry after an ambiguous publish result would
need receiver-side deduplication by source event ID. No model credentials or
GitHub access are needed at runtime.

The network and containers share no files. A remote execution environment can
use the same protocol if it can reach an SSH endpoint and load a dedicated
key and pinned host key. The wire protocol also works with a non-Node client
that can exchange JSON lines over SSH. See the [outbox protocol](https://github.com/mizchi/outbox#protocol-and-storage).
The smoke test also reads the journal with the OpenSSH CLI directly.
