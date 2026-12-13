import { describe, expect, it, vi } from 'vitest';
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
  it('POSTs to the job endpoint', async () => {
    const f = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    await postJobAction(f, 'j 1', 'pause');
    expect(f).toHaveBeenCalledWith('/api/jobs/j%201/pause', { method: 'POST' });
  });
  it('throws the API error text', async () => {
    const f = vi.fn().mockResolvedValue(new Response('job not running', { status: 409 }));
    await expect(postJobAction(f, 'j', 'resume')).rejects.toThrow('job not running');
  });
});
