import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatGreeting } from '../../src/format.mjs';

test('preserves the greeting by default', () => {
  assert.equal(formatGreeting('Hello, Ada!', {}), 'Hello, Ada!');
});
