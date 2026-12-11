import { openLocalOutbox, openSshOutbox } from './outbox_client.mjs';

export function validActor(actor) {
  return typeof actor === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(actor);
}

export function openAgentOutbox({ AGENT_OUTBOX: directory, AGENT_OUTBOX_SSH: destination }) {
  if (!destination && !directory) throw new Error('Set AGENT_OUTBOX or AGENT_OUTBOX_SSH');
  return destination ? openSshOutbox(destination) : openLocalOutbox(directory);
}
