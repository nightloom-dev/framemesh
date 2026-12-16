import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobStatus } from '@framemesh/protocol';
import { availableActions, postJobAction } from './controls.ts';

describe('availableActions', () => {
  const cases: [JobStatus | null, string[]][] = [
    [null, []],
    ['queued', ['cancel']],
    ['running', ['pause', 'cancel']],
    ['paused', ['resume', 'cancel']],
    ['cancelled', []],
    ['done', []],
    ['failed', []],
  ];
  it.each(cases)('%s', (status, expected) => expect(availableActions(status)).toEqual(expected));
});

describe('postJobAction', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('POSTs to the job endpoint', async () => {
    const f = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', f);
    await postJobAction('j 1', 'pause');
    expect(f).toHaveBeenCalledWith('/api/jobs/j%201/pause', { method: 'POST', signal: expect.any(AbortSignal) });
  });
  it('throws the ApiError text, not the raw body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"job not running"}', { status: 409 })));
    await expect(postJobAction('j', 'resume')).rejects.toThrow('job not running');
  });
});
