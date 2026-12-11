import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderGreeting } from '../../src/render.mjs';

test('renders plain text by default', () => {
  assert.equal(renderGreeting('Hello, Ada!', {}), 'Hello, Ada!');
});
