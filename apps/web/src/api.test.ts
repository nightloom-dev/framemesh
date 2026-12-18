import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_BLEND_BYTES } from '@framemesh/protocol';
import { ANCHOR_TIMEOUT_MS, createJob, getJson, HttpError, explorerTxUrl, isNotFound, postJson, sceneBody, uploadBody, validateBlend } from './api.ts';

const ok = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
const stub = (f: unknown) => vi.stubGlobal('fetch', f);
afterEach(() => vi.unstubAllGlobals());

describe('POST /api/jobs', () => {
  it('scene: JSON body', async () => {
    const f = vi.fn().mockResolvedValue(ok({ job_id: 'j1', status: 'queued', position: 2, eta_s: 90 }));
    stub(f);
    expect((await createJob(sceneBody('architectural-loft'))).position).toBe(2);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('/api/jobs');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ scene_id: 'architectural-loft', frames: 24 });
  });
  it('file: multipart field blend', async () => {
    const f = vi.fn().mockResolvedValue(ok({ job_id: 'j1', status: 'queued' }));
    stub(f);
    await createJob(uploadBody(new Blob(['x'])));
    const body = f.mock.calls[0]![1].body as FormData;
    expect(body.get('blend')).toBeInstanceOf(Blob);
    expect(body.get('frames')).toBe('24');
  });
  it('file > 25 MB rejected, wrong extension rejected', () => {
    expect(validateBlend({ name: 'a.blend', size: MAX_BLEND_BYTES + 1 })).toBe(`File is larger than ${MAX_BLEND_BYTES / 1024 / 1024} MB.`);
    expect(validateBlend({ name: 'a.blend', size: MAX_BLEND_BYTES })).toBeNull();
    expect(validateBlend({ name: 'a.zip', size: 1 })).toMatch(/\.blend/);
  });
  it('API errors become readable text', async () => {
    stub(vi.fn().mockResolvedValue(ok({ error: 'Scene is invalid' }, 400)));
    await expect(postJson('/x')).rejects.toThrow('Scene is invalid');
    stub(vi.fn().mockResolvedValue(ok({}, 429)));
    await expect(postJson('/x')).rejects.toThrow(/Too many/);
    stub(vi.fn().mockResolvedValue(ok({}, 413)));
    await expect(postJson('/x')).rejects.toThrow('File is larger than 25 MB.');
    stub(vi.fn().mockRejectedValue(new TypeError('x')));
    await expect(postJson('/x')).rejects.toThrow(/Cannot reach/);
  });
});

describe('explorerTxUrl', () => {
  it('https template', () => expect(explorerTxUrl('https://e/tx/{tx}', '0xdead')).toBe('https://e/tx/0xdead'));
  it('http or garbage template -> null', () => {
    expect(explorerTxUrl('http://e/tx/{tx}', '0xdead')).toBeNull();
    expect(explorerTxUrl('javascript:alert({tx})', '0xdead')).toBeNull();
    expect(explorerTxUrl('nonsense', '0xdead')).toBeNull();
  });
  it('non-hex tx (incl. $&) -> null', () => {
    expect(explorerTxUrl('https://e/{tx}', '0x$&')).toBeNull();
    expect(explorerTxUrl('https://e/{tx}', 'zz')).toBeNull();
  });
});

describe('getJson / HttpError', () => {
  it('GET without a body, 4xx -> ApiError.error with status, 429 and network -> readable text', async () => {
    const f = vi.fn().mockResolvedValue(ok({ job_id: 'j' }));
    stub(f);
    expect(await getJson('/api/jobs/j')).toEqual({ job_id: 'j' });
    expect(f).toHaveBeenCalledWith('/api/jobs/j', { method: 'GET' });
    stub(vi.fn().mockResolvedValue(ok({ error: 'job not found' }, 404)));
    await expect(getJson('/x')).rejects.toMatchObject({ message: 'job not found', status: 404 });
    stub(vi.fn().mockResolvedValue(ok({}, 429)));
    await expect(getJson('/x')).rejects.toBeInstanceOf(HttpError);
    stub(vi.fn().mockRejectedValue(new TypeError('x')));
    await expect(getJson('/x')).rejects.toThrow(/Cannot reach/);
  });
});

describe('isNotFound', () => {
  it('only a coordinator 404; not a network failure, timeout or 5xx', () => {
    expect(isNotFound(new HttpError('Job not found', 404))).toBe(true);
    expect(isNotFound(new HttpError('Request failed (HTTP 502).', 502))).toBe(false);
    expect(isNotFound(new HttpError('Too many requests.', 429))).toBe(false);
    expect(isNotFound(new Error('Cannot reach the coordinator. Check your connection and try again.'))).toBe(false);
    expect(isNotFound(new DOMException('timeout', 'TimeoutError'))).toBe(false);
    expect(isNotFound(null)).toBe(false);
  });
});

describe('POST timeout', () => {
  const MSG = 'No answer from the coordinator. Check the job status before trying again.';
  const hang = (seen: { signal?: AbortSignal }) => vi.fn((_url: string, init: RequestInit) => ((seen.signal = init.signal!), new Promise<never>(() => {})));
  const outcome = (p: Promise<unknown>) => {
    const r: { err?: Error } = {};
    p.catch((e: Error) => (r.err = e));
    return r;
  };

  it('hung POST without a body: error after 30 s, not earlier, signal aborted, no retry', async () => {
    vi.useFakeTimers();
    try {
      const seen: { signal?: AbortSignal } = {};
      const f = hang(seen);
      stub(f);
      const r = outcome(postJson('/api/jobs/j1/pause'));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(r.err).toBeUndefined();
      expect(seen.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(r.err?.message).toBe(MSG);
      expect(seen.signal?.aborted).toBe(true);
      expect(f).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hung FormData upload: error after 5 min, not earlier', async () => {
    vi.useFakeTimers();
    try {
      stub(hang({}));
      const r = outcome(createJob(uploadBody(new Blob(['x']))));
      await vi.advanceTimersByTimeAsync(299_999);
      expect(r.err).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(r.err?.message).toBe(MSG);
    } finally {
      vi.useRealTimers();
    }
  });

  it('anchor: timeout is ANCHOR_TIMEOUT_MS, not 30 s', async () => {
    vi.useFakeTimers();
    try {
      stub(hang({}));
      const r = outcome(postJson('/api/jobs/j1/anchor', undefined, ANCHOR_TIMEOUT_MS));
      await vi.advanceTimersByTimeAsync(ANCHOR_TIMEOUT_MS - 1);
      expect(r.err).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(r.err?.message).toBe(MSG);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fast reply: no error; network drop: same text as before', async () => {
    stub(vi.fn().mockResolvedValue(ok({ ok: true })));
    expect(await postJson('/x')).toEqual({ ok: true });
    stub(vi.fn().mockRejectedValue(new TypeError('x')));
    await expect(postJson('/x')).rejects.toThrow(/Cannot reach the coordinator/);
  });
});
