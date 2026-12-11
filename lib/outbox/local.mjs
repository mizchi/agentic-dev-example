import { randomUUID } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync, watch } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const actorPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const journalPattern = /^(?:main|agent-[a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\.jsonl$/;

export function validActor(actor) {
  return typeof actor === 'string' && actorPattern.test(actor);
}

function publish(directory, actor, details) {
  if (!validActor(actor)) throw new Error('Invalid outbox actor');
  if (!details || typeof details !== 'object' || Array.isArray(details) ||
      typeof details.type !== 'string' || !details.type.trim()) {
    throw new Error('Expected an outbox event object with a type');
  }
  // Existing peers use main.jsonl for this actor.
  const journal = actor === 'main' ? 'main.jsonl' : `agent-${actor}.jsonl`;
  const event = { ...details, actor, id: randomUUID(), published_at_ms: Date.now() };
  appendFileSync(join(directory, journal), JSON.stringify(event) + '\n', { mode: 0o600 });
  return event;
}

function scan(directory, offsets, receive) {
  for (const file of readdirSync(directory, { withFileTypes: true })) {
    if (!file.isFile() || !journalPattern.test(file.name)) continue;
    const bytes = readFileSync(join(directory, file.name));
    const start = offsets.get(file.name) ?? 0;
    const end = bytes.lastIndexOf(10) + 1;
    if (end <= start) continue;

    for (const line of bytes.subarray(start, end).toString('utf8').trimEnd().split('\n')) {
      const event = JSON.parse(line);
      receive(event);
    }
    offsets.set(file.name, end);
  }
}

function snapshot(directory) {
  const events = [];
  scan(directory, new Map(), event => events.push(event));
  return { events, as_of_ms: Date.now() };
}

function subscribe(directory, receive) {
  const offsets = new Map();
  const watcher = watch(directory, (_, filename) => {
    if (!filename || journalPattern.test(filename)) {
      try {
        scan(directory, offsets, receive);
      } catch (error) {
        watcher.emit('error', error);
      }
    }
  });

  try {
    scan(directory, offsets, receive);
    return watcher;
  } catch (error) {
    watcher.close();
    throw error;
  }
}

export function openLocalOutbox(directory) {
  if (!directory || !isAbsolute(directory)) throw new Error('Expected an absolute outbox directory');
  return {
    publish: (actor, details) => publish(directory, actor, details),
    snapshot: () => snapshot(directory),
    watch: receive => subscribe(directory, receive),
  };
}
