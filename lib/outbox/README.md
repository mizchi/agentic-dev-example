# JSONL outbox

The outbox stores typed JSON events and lets processes replay and subscribe to
them. It depends only on Node.js for local use. The remote adapter uses OpenSSH.

```js
import { openLocalOutbox } from './local.mjs';
import { openSshOutbox } from './ssh.mjs';

const outbox = openLocalOutbox('/srv/outbox');
const remote = openSshOutbox('team-outbox');

outbox.publish('builder', { type: 'build_finished', result: 'passed' });
const { events, as_of_ms } = remote.snapshot();
const subscription = remote.watch(event => console.log(event));
subscription.on('error', error => console.error(error.message));
// Call subscription.close() when done.
```

Both adapters implement `publish(actor, details)`, `snapshot()` and
`watch(receive)`. The caller owns event types and payloads. The outbox adds
`actor`, a UUID `id` and `published_at_ms`. `as_of_ms` comes from the outbox
host. Journals are append-only and preserve order within each actor. A watch
replays all complete records, then emits new ones. Event IDs can be used to
deduplicate after reconnecting. Keep the journal directory outside checkouts.

## SSH protocol

Bind one restricted SSH key to `serve.mjs DIRECTORY ACTOR [TYPE ...]` as its
forced command. The key can read and watch the directory and can publish only
the configured types as that actor. Omit the types for a reader key. Keep the
server files in a trusted checkout. Writers on the same host can use the local
adapter with the same directory.

The client sends one JSON line on stdin. Operations are `{"op":"snapshot"}`,
`{"op":"watch"}`, and `{"op":"publish","actor":"builder","details":{...}}`.
One-shot operations return one JSON line. A watch streams one event per line
for as long as the client keeps stdin open. Requests are limited to 64 KiB.
The SSH adapter bounds one-shot replies to 16 MiB. Disconnects surface as
subscription errors so the caller can decide when to reconnect.

The [Pi Durable container experiment](../../experiments/pi_durable/README.md)
uses replay and event IDs to recover an interrupted worker with a private
SQLite volume.
