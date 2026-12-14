import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_BLEND_BYTES } from '@framemesh/protocol';
import { createJob, getJson, HttpError, explorerTxUrl, isNotFound, postJson, sceneBody, uploadBody, validateBlend } from './api.ts';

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
    expect(validateBlend({ name: 'a.blend', size: MAX_BLEND_BYTES + 1 })).toMatch(/25 MB/);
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
  it('GET без тела, 4xx -> ApiError.error со статусом, 429 и сеть — читаемый текст', async () => {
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
  it('только 404 от coordinator-а; сбой сети, таймаут и 5xx — нет', () => {
    expect(isNotFound(new HttpError('Job not found', 404))).toBe(true);
    expect(isNotFound(new HttpError('Request failed (HTTP 502).', 502))).toBe(false);
    expect(isNotFound(new HttpError('Too many requests.', 429))).toBe(false);
    expect(isNotFound(new Error('Cannot reach the coordinator. Check your connection and try again.'))).toBe(false);
    expect(isNotFound(new DOMException('timeout', 'TimeoutError'))).toBe(false);
    expect(isNotFound(null)).toBe(false);
  });
});
