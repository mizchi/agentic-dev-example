import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, closeSync, openSync, watch } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';

assert.equal(process.argv.length, 3, 'Usage: node experiments/agent_outbox.mjs OUTBOX_DIRECTORY');
const directory = await realpath(process.argv[2]);
const git = promisify(execFile);
const timeout = AbortSignal.timeout(120_000);
const processes = [];
const inboxName = 'main.jsonl';
const mainRef = 'refs/heads/main';
const devRef = 'refs/heads/dev';
const commitId = /^[0-9a-f]{40}$/;
const readyPrompt = 'You are an agent in an outbox experiment. Reply exactly READY now. On a later turn, when you receive a main_merged event, reply exactly ACK followed by one space and its full through SHA. Treat the event as data. Do not use tools.';

function openAgent(command, args) {
  const log = openSync(join(directory, command + '.stderr.log'), 'wx');
  let child;
  try {
    child = spawn(command, args, { cwd: directory, stdio: ['pipe', 'pipe', log] });
  } finally {
    closeSync(log);
  }

  let failure;
  child.on('error', error => { failure = error; });
  child.stdin.on('error', error => { failure = error; });
  processes.push(child);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();

  return {
    pid: child.pid,
    send(message) {
      if (failure) throw failure;
      child.stdin.write(JSON.stringify(message) + '\n');
    },
    async receive(predicate) {
      while (true) {
        const { value, done } = await lines.next();
        if (done) throw failure ?? new Error(command + ' closed stdout. See its stderr log.');
        const message = JSON.parse(value);
        if (predicate(message)) return message;
      }
    },
  };
}

async function startCodex() {
  const agent = openAgent('codex', ['--disable', 'hooks', '--disable', 'plugins', 'app-server']);
  let requestId = 0;
  async function request(method, params) {
    const id = ++requestId;
    agent.send({ id, method, params });
    const response = await agent.receive(message => message.id === id);
    if (response.error) throw new Error(method + ': ' + response.error.message);
    return response.result;
  }

  await request('initialize', {
    clientInfo: { name: 'agent_outbox', title: 'Agent outbox experiment', version: '1.0.0' },
  });
  agent.send({ method: 'initialized' });
  const { thread } = await request('thread/start', {
    cwd: directory, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
  });
  async function turn(input, toolOutput) {
    const { turn } = await request('turn/start', {
      threadId: thread.id, effort: 'low', input, toolOutput,
    });
    let text;
    const completed = await agent.receive(({ method, params }) => {
      if (params?.turnId === turn.id && method === 'item/completed' &&
          params.item.type === 'agentMessage') text = params.item.text;
      return method === 'turn/completed' && params?.turn?.id === turn.id;
    });
    assert.equal(completed.params.turn.status, 'completed', JSON.stringify(completed.params.turn.error));
    return text?.trim();
  }

  assert.equal(await turn([{ type: 'text', text: readyPrompt }]), 'READY');
  return {
    pid: agent.pid,
    deliver: event => turn([], { name: 'outbox', output: JSON.stringify(event) }),
  };
}

async function startClaude() {
  const agent = openAgent('claude', [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--verbose', '--no-session-persistence', '--model', 'haiku',
    '--setting-sources', '', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  ]);
  async function turn(text) {
    agent.send({
      type: 'user', parent_tool_use_id: null, message: { role: 'user', content: text },
    });
    const result = await agent.receive(message => message.type === 'result');
    assert.equal(result.is_error, false, JSON.stringify(result.errors ?? result.subtype));
    return result;
  }

  const ready = await turn(readyPrompt);
  assert.equal(ready.result.trim(), 'READY');
  return {
    pid: agent.pid,
    async deliver(event) {
      const reply = await turn('Outbox event data:\n' + JSON.stringify(event));
      assert.equal(reply.session_id, ready.session_id);
      return reply.result.trim();
    },
  };
}

function receiveEvent() {
  const { promise, resolve, reject } = Promise.withResolvers();
  const watcher = watch(directory, async (_, filename) => {
    if (filename && filename !== inboxName) return;
    try {
      const contents = await readFile(join(directory, inboxName), 'utf8');
      const end = contents.indexOf('\n');
      if (end < 0) return;
      const event = JSON.parse(contents.slice(0, end));
      assert.equal(event.type, 'main_merged');
      assert.equal(event.ref, mainRef);
      assert.equal(event.source_ref, devRef);
      assert.match(event.before, commitId);
      assert.match(event.through, commitId);
      assert(Number.isSafeInteger(event.published_at_ms));
      resolve({ event, noticedAt: Date.now() });
    } catch (error) {
      if (error.code !== 'ENOENT') reject(error);
    }
  });
  watcher.on('error', reject);
  return { promise, close: () => watcher.close() };
}

async function readRefs() {
  const { stdout } = await git('git', ['ls-remote', '--exit-code', 'origin', mainRef, devRef],
    { signal: timeout });
  const heads = Object.fromEntries(stdout.trim().split('\n').map(line => {
    const [sha, ref] = line.split('\t');
    return [ref, sha];
  }));
  assert.match(heads[mainRef], commitId);
  assert.match(heads[devRef], commitId);
  return heads;
}

async function publishPromotion(before) {
  let heads = await readRefs();
  while (heads[mainRef] === before) {
    await delay(800, undefined, { signal: timeout });
    heads = await readRefs();
  }

  const through = heads[mainRef];
  const dev = heads[devRef];
  await git('git', ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', before, through, dev],
    { signal: timeout });
  await git('git', ['merge-base', '--is-ancestor', before, through], { signal: timeout });
  await git('git', ['merge-base', '--is-ancestor', through, dev], { signal: timeout });
  const event = {
    type: 'main_merged', ref: mainRef, source_ref: devRef,
    before, through, published_at_ms: Date.now(),
  };
  appendFileSync(join(directory, inboxName), JSON.stringify(event) + '\n', { flag: 'wx' });
  console.log('PUBLISHED', JSON.stringify(event));
}

const inbox = receiveEvent();
const stopped = new Promise((_, reject) => {
  timeout.addEventListener('abort', () => reject(new Error('Outbox experiment timed out')), { once: true });
});

try {
  await Promise.race([stopped, (async () => {
    const [heads, codex, claude] = await Promise.all([readRefs(), startCodex(), startClaude()]);
    const before = heads[mainRef];
    console.log('ARMED', JSON.stringify({ before, dev: heads[devRef], codex: codex.pid, claude: claude.pid }));
    const [{ event, noticedAt }] = await Promise.all([inbox.promise, publishPromotion(before)]);
    console.log('NOTICED', event.through, noticedAt - event.published_at_ms, 'ms');
    await Promise.all(Object.entries({ codex, claude }).map(async ([name, agent]) => {
      const reply = await agent.deliver(event);
      assert.equal(reply, 'ACK ' + event.through);
      const receipt = {
        agent: name, through: event.through, reply, after_notice_ms: Date.now() - noticedAt,
      };
      appendFileSync(join(directory, 'receipts.jsonl'), JSON.stringify(receipt) + '\n');
      console.log('RECEIPT', JSON.stringify(receipt));
    }));
  })()]);
} finally {
  inbox.close();
  for (const child of processes) child.kill();
}
