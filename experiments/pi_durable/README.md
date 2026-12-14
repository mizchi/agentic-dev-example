# Pi Durable worker experiment

Run from the repository root with Docker, Node.js, OpenSSH's `ssh-keygen`, and ripgrep.
Set `DOCKER_CONTEXT` if the daemon uses a named context.

```sh
sh experiments/pi_durable/smoke.sh
```

The script creates an internal Docker network. The server uses OpenSSH and the
pinned [`mizchi/outbox` binary](https://github.com/mizchi/outbox/releases/tag/v0.1.0)
to serve its JSONL journal. The worker uses the same binary and an SSH client
to receive a targeted repair request. It writes
an entry to a Pi Durable conversation with the event ID as `requestId`.
Pi Durable saves its SQLite database on a volume used only by the worker.
The smoke test kills the worker before it sends a receipt, starts a replacement
with the same volume, and asserts that replay reused the same submission ID
and the same transcript entry ID. The replacement publishes a receipt over
SSH, which the test checks in the original outbox. The test then runs the
worker for 20 more repairs against the same SQLite database and verifies
one receipt and one distinct submission per repair.

Pi Durable 1.9.1 runs with an empty model registry. The repair's event ID
identifies the durable submission. On startup the worker reads its own
receipts from the outbox and skips repairs it has already acknowledged. Run
one worker at a time per actor. No model credentials or GitHub access are
needed at runtime.

The network and containers share no files. A remote execution environment can
use the same protocol if it can reach an SSH endpoint and load a dedicated
key and pinned host key. The wire protocol also works with a non-Node client
that can exchange JSON lines over SSH. See the [outbox protocol](https://github.com/mizchi/outbox#protocol-and-storage).
The smoke test also reads the journal with the OpenSSH CLI directly.

You can run the Pi worker on a normal host or an exe.dev VM through the
[same SSH setup](../../docs/with_outbox.md#remote-workers). Give the
worker's key permission to publish `worker_received`.

```sh
npm run pi-worker -- team-outbox
```

The launcher installs dependencies on first use and when the lockfile changes.
It handles one unacknowledged targeted repair per run. The default actor is `pi-worker`.
Pass an actor after the SSH alias to use a different key identity. The SQLite
file defaults to `$XDG_STATE_HOME/agentic-dev-example/<actor>.sqlite` or
`~/.local/state/agentic-dev-example/<actor>.sqlite`. Set `PI_DURABLE_DB` to choose another path.
