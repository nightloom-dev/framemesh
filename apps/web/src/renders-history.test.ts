import { describe, expect, it } from 'vitest';
import { addRender, loadRenders, removeRender, setTrips, MAX_RENDERS, RENDERS_KEY, type RenderEntry } from './renders-history.ts';

const mem = (init?: string) => {
  const m = new Map<string, string>(init === undefined ? [] : [[RENDERS_KEY, init]]);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const e = (id: string, scene: RenderEntry['scene'] = 'upload'): RenderEntry => ({ job_id: id, scene, created_at: '2026-12-16T10:00:00Z' });

describe('renders-history', () => {
  it('empty and malformed JSON -> empty list', () => {
    expect(loadRenders(mem())).toEqual([]);
    for (const bad of ['{', 'null', '{"a":1}', '[1,{"job_id":1}]']) expect(loadRenders(mem(bad)), bad).toEqual([]);
  });
  it('newest first; a repeated id moves the entry to the top without a duplicate', () => {
    const s = mem();
    addRender(s, e('a'));
    addRender(s, e('b'));
    addRender(s, e('a', 'neon-fiber-crystal'));
    expect(loadRenders(s).map((x) => x.job_id)).toEqual(['a', 'b']);
    expect(loadRenders(s)[0]!.scene).toBe('neon-fiber-crystal');
  });
  it(`at most ${MAX_RENDERS}: old ones are dropped`, () => {
    const s = mem();
    for (let i = 0; i < MAX_RENDERS + 5; i++) addRender(s, e(`j${i}`));
    const ids = loadRenders(s).map((x) => x.job_id);
    expect(ids).toHaveLength(MAX_RENDERS);
    expect(ids[0]).toBe(`j${MAX_RENDERS + 4}`);
  });
  it('storage refuses writes -> no crash', () => {
    expect(() => addRender({ getItem: () => null, setItem: () => { throw new Error('quota'); } }, e('a'))).not.toThrow();
  });
  it('malformed entries are skipped, valid ones kept', () => {
    expect(loadRenders(mem(JSON.stringify([e('ok'), { job_id: 5 }, null])))).toEqual([e('ok')]);
  });
  it('removeRender removes one entry, the rest stay', () => {
    const s = mem();
    addRender(s, e('a'));
    addRender(s, e('b'));
    removeRender(s, 'a');
    expect(loadRenders(s).map((x) => x.job_id)).toEqual(['b']);
    removeRender(s, 'zzz');
    expect(loadRenders(s)).toHaveLength(1);
  });
  it('setTrips: only upward; unknown id and old entries without the field do not break', () => {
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
