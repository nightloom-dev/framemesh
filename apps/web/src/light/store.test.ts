import { expect, it } from 'vitest';
import type { FrameColor } from './analyze.ts';
import { createStore } from './store.ts';

const fc = (frameId: number) => ({ frameId }) as FrameColor;

it('accent source: playhead, else selected, else last verified; none without verified frames', () => {
  const s = createStore();
  expect(s.source()).toBeNull();
  [3, 1, 2].forEach((k) => (s.put(fc(k)), s.verify(k)));
  expect(s.source()).toBe(2); // last by verification time, not by number
  s.select(1);
  expect(s.source()).toBe(1);
  s.setPlayhead(3);
  expect(s.source()).toBe(3);
  s.setPlayhead(null);
  expect(s.source()).toBe(1);
});

it('only verified frames give color: a selected unverified frame does not become the source', () => {
  const s = createStore();
  s.put(fc(1));
  s.verify(1);
  s.put(fc(5)); // analyzed, not verified
  s.verify(7); // verification without analysis does not count
  s.select(5);
  s.setPlayhead(7);
  expect(s.source()).toBe(1);
});

it('subscribers are notified of changes; reset forgets the render', () => {
  const s = createStore();
  let calls = 0;
  const off = s.subscribe(() => calls++);
  s.put(fc(1));
  s.verify(1);
  s.verify(1); // a repeat is not a change
  s.select(1);
  s.setPlayhead(1);
  s.setPlayhead(1); // a repeat is not a change
  s.setFinale('done');
  expect(calls).toBe(5);
  s.reset();
  expect([s.get(1), s.source(), s.selected(), s.playhead(), s.finale()]).toEqual([undefined, null, null, null, 'none']);
  off();
  s.put(fc(2));
  expect(calls).toBe(6);
});
