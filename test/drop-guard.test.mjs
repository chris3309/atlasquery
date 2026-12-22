import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardFileDrops, isFileDrag } from '../public/drop-guard.js';

const dragEvent = (type, types) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  event.dataTransfer = { types, dropEffect: 'copy' };
  return event;
};

test('isFileDrag reads the drag types', () => {
  assert.equal(isFileDrag({ types: ['Files'] }), true);
  assert.equal(isFileDrag({ types: ['text/plain'] }), false);
  assert.equal(isFileDrag(null), false);
  assert.equal(isFileDrag({}), false);
});

test('a file dropped where nothing takes it is cancelled and reported', () => {
  const doc = new EventTarget();
  const misses = [];
  guardFileDrops(doc, event => misses.push(event.type));
  const over = dragEvent('dragover', ['Files']);
  doc.dispatchEvent(over);
  assert.equal(over.defaultPrevented, true);
  assert.equal(over.dataTransfer.dropEffect, 'none');
  const drop = dragEvent('drop', ['Files']);
  doc.dispatchEvent(drop);
  assert.equal(drop.defaultPrevented, true);
  assert.deepEqual(misses, ['drop']);
});

test('drops a target already took, and text drags, are left alone', () => {
  const doc = new EventTarget();
  const misses = [];
  // A target that takes files listens first, as an element below the document would on bubbling.
  doc.addEventListener('drop', event => event.preventDefault());
  doc.addEventListener('dragover', event => event.preventDefault());
  guardFileDrops(doc, event => misses.push(event));
  const over = dragEvent('dragover', ['Files']);
  doc.dispatchEvent(over);
  assert.equal(over.dataTransfer.dropEffect, 'copy');
  doc.dispatchEvent(dragEvent('drop', ['Files']));
  assert.equal(misses.length, 0);

  const plain = new EventTarget();
  guardFileDrops(plain, event => misses.push(event));
  const text = dragEvent('drop', ['text/plain']);
  plain.dispatchEvent(text);
  assert.equal(text.defaultPrevented, false);
  const textOver = dragEvent('dragover', ['text/plain']);
  plain.dispatchEvent(textOver);
  assert.equal(textOver.defaultPrevented, false);
  assert.equal(misses.length, 0);
});

test('a drop on a file input is left to the browser', () => {
  const doc = new EventTarget();
  const misses = [];
  guardFileDrops(doc, event => misses.push(event));
  const input = new EventTarget();
  input.tagName = 'INPUT';
  input.type = 'file';
  // Node's EventTarget has no tree, so the event is given the file input as its target directly.
  const drop = dragEvent('drop', ['Files']);
  Object.defineProperty(drop, 'target', { value: input });
  doc.dispatchEvent(drop);
  assert.equal(drop.defaultPrevented, false);
  assert.equal(misses.length, 0);
});
