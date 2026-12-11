import { formatGreeting } from './format.mjs';
import { renderGreeting } from './render.mjs';

const args = process.argv.slice(2);
const options = { upper: args.includes('--upper'), json: args.includes('--json') };
const name = args.find(arg => !arg.startsWith('--')) ?? 'world';
const greeting = `Hello, ${name}!`;

console.log(formatGreeting(renderGreeting(greeting, options), options));
