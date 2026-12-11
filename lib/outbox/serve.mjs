import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { openLocalOutbox, validActor } from './local.mjs';

function send(value) {
  process.stdout.write(JSON.stringify(value) + '\n');
  if (process.stdout.writableLength > 16 * 1024 * 1024) {
    throw new Error('Outbox subscriber is too slow');
  }
}

async function serve([directory, actor, ...types]) {
  if (!validActor(actor)) throw new Error('Usage: serve.mjs OUTBOX_DIRECTORY ACTOR [PUBLISH_TYPE ...]');
  const outbox = openLocalOutbox(directory);
  const input = createInterface({ input: process.stdin, terminal: false });
  let requestBytes = 0;
  process.stdin.on('data', chunk => {
    requestBytes += chunk.length;
    if (requestBytes > 64 * 1024) {
      console.error('Outbox request exceeds 64 KiB');
      process.exit(1);
    }
  });

  try {
    const { value } = await input[Symbol.asyncIterator]().next();
    const request = JSON.parse(value);
    switch (request?.op) {
      case 'publish':
        if (request.actor !== actor || !types.includes(request.details?.type)) {
          throw new Error('Outbox key cannot publish this actor or event type');
        }
        send(outbox.publish(actor, request.details));
        break;
      case 'snapshot':
        send(outbox.snapshot());
        break;
      case 'watch': {
        if (process.stdin.readableEnded) break;
        const watcher = outbox.watch(send);
        const stopped = new AbortController();
        try {
          await Promise.race([
            once(input, 'close', { signal: stopped.signal }),
            once(process.stdout, 'error', { signal: stopped.signal }).then(([error]) => { throw error; }),
            once(watcher, 'error', { signal: stopped.signal }).then(([error]) => { throw error; }),
          ]);
        } finally {
          watcher.close();
          stopped.abort();
        }
        break;
      }
      default:
        throw new Error('Expected publish, snapshot or watch');
    }
  } finally {
    input.close();
    process.stdin.pause();
  }
}

try {
  await serve(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
