import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { openSshOutbox } from '../../lib/outbox/ssh.mjs';

const actor = 'pi-worker';
const kind = 'outbox.repair_requested';

function nextRepair(outbox) {
  return new Promise((resolve, reject) => {
    const subscription = outbox.watch(event => {
      if (event.actor !== 'main' || event.target !== actor) return;
      if (event.type === 'worker_ready') console.log('SUBSCRIBED');
      if (event.type === 'repair_requested') {
        subscription.close();
        clearTimeout(timeout);
        resolve(event);
      }
    });
    const timeout = setTimeout(() => {
      subscription.close();
      reject(new Error('Timed out waiting for a repair request'));
    }, 15_000);
    subscription.on('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

const outbox = openSshOutbox(process.env.AGENT_OUTBOX_SSH);
const event = await nextRepair(outbox);
const storage = await openNodeSqliteStorage('/state/session.sqlite');
const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, context);
try {
  const conversation = await harness.root(context);
  const submission = await conversation.submit({
    type: 'write', requestId: event.id, entry: { kind, data: event },
  }, context);
  const settled = await submission.wait(context);
  assert.equal(settled.status, 'done');
  const { items } = await conversation.entries({ order: 'ascending' }, 20, undefined, context);
  assert.equal(items.filter(entry => entry.kind === kind && entry.data.id === event.id).length, 1);
  const receipt = { event_id: event.id, submission_id: submission.id };
  console.log('STORED', JSON.stringify(receipt));
  if (process.argv.includes('--wait-for-crash')) await delay(30_000);
  outbox.publish(actor, { type: 'worker_received', ...receipt });
} finally {
  await harness.close(context);
}
