import { describe, expect, it } from 'vitest';
import { addRender, loadRenders, removeRender, setTrips, MAX_RENDERS, RENDERS_KEY, type RenderEntry } from './renders-history.ts';

const mem = (init?: string) => {
  const m = new Map<string, string>(init === undefined ? [] : [[RENDERS_KEY, init]]);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const e = (id: string, scene: RenderEntry['scene'] = 'upload'): RenderEntry => ({ job_id: id, scene, created_at: '2026-12-16T10:00:00Z' });

describe('renders-history', () => {
  it('пусто и битый JSON — пустой список', () => {
    expect(loadRenders(mem())).toEqual([]);
    for (const bad of ['{', 'null', '{"a":1}', '[1,{"job_id":1}]']) expect(loadRenders(mem(bad)), bad).toEqual([]);
  });
  it('новые первыми, повтор id поднимает запись наверх без дубля', () => {
    const s = mem();
    addRender(s, e('a'));
    addRender(s, e('b'));
    addRender(s, e('a', 'neon-fiber-crystal'));
    expect(loadRenders(s).map((x) => x.job_id)).toEqual(['a', 'b']);
    expect(loadRenders(s)[0]!.scene).toBe('neon-fiber-crystal');
  });
  it(`не больше ${MAX_RENDERS}: старые отбрасываются`, () => {
    const s = mem();
    for (let i = 0; i < MAX_RENDERS + 5; i++) addRender(s, e(`j${i}`));
    const ids = loadRenders(s).map((x) => x.job_id);
    expect(ids).toHaveLength(MAX_RENDERS);
    expect(ids[0]).toBe(`j${MAX_RENDERS + 4}`);
  });
  it('хранилище не пишет — не падаем', () => {
    expect(() => addRender({ getItem: () => null, setItem: () => { throw new Error('quota'); } }, e('a'))).not.toThrow();
  });
  it('записи не той формы пропускаются, годные остаются', () => {
    expect(loadRenders(mem(JSON.stringify([e('ok'), { job_id: 5 }, null])))).toEqual([e('ok')]);
  });
  it('removeRender убирает одну запись, остальные на месте', () => {
    const s = mem();
    addRender(s, e('a'));
    addRender(s, e('b'));
    removeRender(s, 'a');
    expect(loadRenders(s).map((x) => x.job_id)).toEqual(['b']);
    removeRender(s, 'zzz');
    expect(loadRenders(s)).toHaveLength(1);
  });
  it('setTrips: только вверх, чужой id и старые записи без поля не ломаются', () => {
    const s = mem();
    addRender(s, e('a'));
    expect(loadRenders(s)[0]!.trips).toBeUndefined();
    setTrips(s, 'a', 2);
    setTrips(s, 'a', 1);
    setTrips(s, 'zzz', 5);
    expect(loadRenders(s)).toEqual([{ ...e('a'), trips: 2 }]);
    expect(() => setTrips({ getItem: s.getItem, setItem: () => { throw new Error('quota'); } }, 'a', 3)).not.toThrow();
  });
});
