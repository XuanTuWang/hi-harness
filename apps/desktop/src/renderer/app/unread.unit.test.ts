import assert from 'node:assert/strict';
import test from 'node:test';
import { updateUnread } from './unread.js';

test('unread state reuses the previous object only for identical main and ordered goals', () => {
  const previous = { main: true, goalIds: ['a', 'b'] };
  assert.equal(updateUnread(previous, { main: true, goalIds: ['a', 'b'] }), previous);
  for (const next of [
    { main: false, goalIds: ['a', 'b'] },
    { main: true, goalIds: ['b', 'a'] },
    { main: true, goalIds: ['a', 'b', 'c'] },
    { main: true, goalIds: [] },
  ])
    assert.deepEqual(updateUnread(previous, next), next);
});
