import { commitHook } from './agent_commits.mjs';

try {
  const [command, ...args] = process.argv.slice(2);
  commitHook(command, args, process.env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
