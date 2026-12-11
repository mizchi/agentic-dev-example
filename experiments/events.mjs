import { openLocalOutbox } from '../lib/outbox/local.mjs';
import { openSshOutbox } from '../lib/outbox/ssh.mjs';

export { validActor } from '../lib/outbox/local.mjs';

export function openAgentOutbox({ AGENT_OUTBOX: directory, AGENT_OUTBOX_SSH: destination }) {
  if (!destination && !directory) throw new Error('Set AGENT_OUTBOX or AGENT_OUTBOX_SSH');
  return destination ? openSshOutbox(destination) : openLocalOutbox(directory);
}
