import { expect, it } from 'vitest';
import type { FrameColor } from './analyze.ts';
import { createStore } from './store.ts';

const fc = (frameId: number) => ({ frameId }) as FrameColor;

it('источник акцента: плейхед, иначе выбранный, иначе последний подтверждённый; без подтверждённых — нет', () => {
  const s = createStore();
  expect(s.source()).toBeNull();
  [3, 1, 2].forEach((k) => (s.put(fc(k)), s.verify(k)));
  expect(s.source()).toBe(2); // последний по времени подтверждения, не по номеру
  s.select(1);
  expect(s.source()).toBe(1);
  s.setPlayhead(3);
  expect(s.source()).toBe(3);
  s.setPlayhead(null);
  expect(s.source()).toBe(1);
});

it('цвет дают только подтверждённые кадры: выбранный кадр без подтверждения источником не становится', () => {
  const s = createStore();
  s.put(fc(1));
  s.verify(1);
  s.put(fc(5)); // анализ есть, подтверждения нет
  s.verify(7); // подтверждение без анализа не считается
  s.select(5);
  s.setPlayhead(7);
  expect(s.source()).toBe(1);
});

it('подписчики узнают об изменениях; reset забывает рендер', () => {
  const s = createStore();
  let calls = 0;
  const off = s.subscribe(() => calls++);
  s.put(fc(1));
  s.verify(1);
  s.verify(1); // повтор — не изменение
  s.select(1);
  s.setPlayhead(1);
  s.setPlayhead(1); // повтор — не изменение
  s.setFinale('done');
  expect(calls).toBe(5);
  s.reset();
  expect([s.get(1), s.source(), s.selected(), s.playhead(), s.finale()]).toEqual([undefined, null, null, null, 'none']);
  off();
  s.put(fc(2));
  expect(calls).toBe(6);
});
