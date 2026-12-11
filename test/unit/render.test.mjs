import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderGreeting } from '../../src/render.mjs';

test('renders plain text by default', () => {
  assert.equal(renderGreeting('Hello, Ada!', {}), 'Hello, Ada!');
});

test('renders the greeting as JSON when requested', () => {
  assert.deepEqual(JSON.parse(renderGreeting('Hello, "Ada"!', { json: true })), {
    greeting: 'Hello, "Ada"!',
  });
});
