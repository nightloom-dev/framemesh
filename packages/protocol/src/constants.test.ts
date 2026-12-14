import { describe, expect, it } from 'vitest';
import { JOB_ID_RE, ROGUE_MODES, WORKER_IDS } from './constants.ts';
import { fixtures } from './fixtures.ts';
import type { RogueMode, WorkerId } from './types.ts';

// Record<..., true> не соберётся, если в типе появится значение, которого нет в списке (и наоборот).
const workers: Record<WorkerId, true> = { w1: true, w2: true, w3: true };
const modes: Record<RogueMode, true> = { wrong_key: true, garbage: true, upscale: true };

describe('константы контракта', () => {
  it('WORKER_IDS и ROGUE_MODES покрывают все значения типа, без повторов', () => {
    expect([...WORKER_IDS].sort()).toEqual(Object.keys(workers).sort());
    expect([...ROGUE_MODES].sort()).toEqual(Object.keys(modes).sort());
  });

  it('JOB_ID_RE: id из фикстур проходит, обход пути, пустая и длинная строки — нет', () => {
    expect(JOB_ID_RE.test(fixtures.createJobResponse.job_id)).toBe(true);
    expect(JOB_ID_RE.test('a'.repeat(64))).toBe(true);
    for (const bad of ['../x', 'a/b', 'a.b', '', 'a'.repeat(65)]) expect(JOB_ID_RE.test(bad), bad).toBe(false);
  });
});
