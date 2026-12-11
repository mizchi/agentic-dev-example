import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';

export function openSshOutbox(destination) {
  if (!/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(destination)) {
    throw new Error('Expected an SSH hostname or config alias for the outbox');
  }
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '--', destination];

  function request(operation) {
    const response = execFileSync('ssh', args, {
      input: JSON.stringify(operation) + '\n',
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'inherit'],
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return JSON.parse(response);
  }

  return {
    publish: (actor, details) => request({ op: 'publish', actor, details }),
    snapshot: () => request({ op: 'snapshot' }),
    watch(receive) {
      const subscription = new EventEmitter();
      const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'inherit'] });
      const lines = createInterface({ input: child.stdout });
      let closed = false;
      subscription.close = () => {
        if (closed) return;
        closed = true;
        lines.close();
        child.kill();
      };
      function fail(error) {
        if (closed) return;
        subscription.close();
        subscription.emit('error', error);
      }
      child.on('error', fail);
      child.stdin.on('error', fail);
      child.on('close', (code, signal) => {
        fail(new Error(`Outbox SSH subscription ended (${signal ?? code})`));
      });
      lines.on('line', line => {
        try {
          receive(JSON.parse(line));
        } catch (error) {
          fail(error);
        }
      });
      // The open input stream ties the server's watcher to this SSH session.
      child.stdin.write(JSON.stringify({ op: 'watch' }) + '\n');
      return subscription;
    },
  };
}
