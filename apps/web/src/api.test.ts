import { describe, expect, it, vi } from 'vitest';
import { createJob, explorerTxUrl, sceneRequest, uploadRequest, validateBlend, MAX_BLEND_BYTES } from './api.ts';

const ok = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

describe('POST /api/jobs', () => {
  it('scene: JSON body', async () => {
    const f = vi.fn().mockResolvedValue(ok({ job_id: 'j1', status: 'queued', position: 2, eta_s: 90 }));
    const r = await createJob(f, sceneRequest('architectural-loft'));
    expect(r.position).toBe(2);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('/api/jobs');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ scene_id: 'architectural-loft', frames: 24 });
  });
  it('file: multipart field blend', () => {
    const file = new Blob(['x']);
    const body = uploadRequest(file).body as FormData;
    expect(body.get('blend')).toBeInstanceOf(Blob);
    expect(body.get('frames')).toBe('24');
  });
  it('file > 25 MB rejected, wrong extension rejected', () => {
    expect(validateBlend({ name: 'a.blend', size: MAX_BLEND_BYTES + 1 })).toMatch(/25 MB/);
    expect(validateBlend({ name: 'a.blend', size: MAX_BLEND_BYTES })).toBeNull();
    expect(validateBlend({ name: 'a.zip', size: 1 })).toMatch(/\.blend/);
  });
  it('API errors become readable text', async () => {
    await expect(createJob(vi.fn().mockResolvedValue(ok({ error: 'Scene is invalid' }, 400)), {})).rejects.toThrow('Scene is invalid');
    await expect(createJob(vi.fn().mockResolvedValue(ok({}, 429)), {})).rejects.toThrow(/Too many/);
    await expect(createJob(vi.fn().mockRejectedValue(new TypeError('x')), {})).rejects.toThrow(/Cannot reach/);
  });
});

it('explorer url', () => {
  expect(explorerTxUrl('https://e/tx/{tx}', '0xdead')).toBe('https://e/tx/0xdead');
});
