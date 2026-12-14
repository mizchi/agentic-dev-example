import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { openSshOutbox } from '../outbox_client.mjs';

const actor = process.env.AGENT_ID || 'pi-worker';
const kind = 'outbox.repair_requested';

async function nextRepair(outbox) {
  const receivedEventIds = new Set();
  for (const event of outbox.snapshot().events) {
    if (event.actor === actor && event.type === 'worker_received') receivedEventIds.add(event.event_id);
  }
  const { promise, resolve, reject } = Promise.withResolvers();
  const subscription = outbox.watch(event => {
    if (event.actor !== 'main' || event.target !== actor) return;
    if (event.type === 'worker_ready') console.log('SUBSCRIBED');
    if (event.type === 'repair_requested' && !receivedEventIds.has(event.id)) resolve(event);
  });
  subscription.once('error', reject);
  const timeout = setTimeout(reject, 15_000, new Error('Timed out waiting for a repair request'));
  try {
    return await promise;
  } finally {
    clearTimeout(timeout);
    subscription.close();
  }
}

const outbox = openSshOutbox(process.env.AGENT_OUTBOX_SSH);
const event = await nextRepair(outbox);
const storage = await openNodeSqliteStorage(process.env.PI_DURABLE_DB || '/state/session.sqlite');
const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, context);
try {
  const conversation = await harness.root(context);
  const submission = await conversation.submit({
    type: 'write', requestId: event.id, entry: { kind, data: event },
  }, context);
  const settled = await submission.wait(context);
  assert.equal(settled.status, 'done');
  const { items: [entry] } = await conversation.entries(
    { minEntryId: settled.entry, maxEntryId: settled.entry }, 1, undefined, context,
  );
  assert.equal(entry?.kind, kind);
  assert.equal(entry.data.id, event.id);
  const receipt = { event_id: event.id, submission_id: submission.id };
  console.log('STORED', JSON.stringify({ ...receipt, entry_id: entry.id }));
  if (process.argv.includes('--wait-for-crash')) await delay(30_000);
  outbox.publish(actor, { type: 'worker_received', ...receipt });
} finally {
  await harness.close(context);
}
