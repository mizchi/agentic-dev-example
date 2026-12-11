import { randomUUID } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync, watch } from 'node:fs';
import { join } from 'node:path';

const actorPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const journalPattern = /^(?:main|agent-[a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\.jsonl$/;

export function validActor(actor) {
  return typeof actor === 'string' && actorPattern.test(actor);
}

export function publish(directory, actor, details) {
  if (!validActor(actor)) throw new Error('Invalid agent name');
  const journal = actor === 'main' ? 'main.jsonl' : `agent-${actor}.jsonl`;
  const event = { ...details, actor, id: randomUUID(), published_at_ms: Date.now() };
  appendFileSync(join(directory, journal), JSON.stringify(event) + '\n');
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

export function readEvents(directory) {
  const events = [];
  scan(directory, new Map(), event => events.push(event));
  return events;
}

export function watchEvents(directory, receive) {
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
