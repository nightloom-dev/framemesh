import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AbortedError, type JobSource } from '../source/types.ts';
import { createCheckStore } from './store.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const h = ('0x' + 'ab'.repeat(32)) as `0x${string}`;
const attempt = { payment_hash: h, preimage: '0x' + '11'.repeat(32), nonce: '0x00', aad: '0x00' } as never;
const refsJson = { ref_png: '', tile_png: '', x: 0, y: 0 } as never;
const src = (blob: () => Promise<Uint8Array>, refs: () => Promise<unknown>) => ({ blob: vi.fn(blob), refs: vi.fn(refs) }) as unknown as JobSource & { blob: ReturnType<typeof vi.fn>; refs: ReturnType<typeof vi.fn> };
const aborted = () => Promise.reject(new AbortedError());
const ct = () => Promise.resolve(new Uint8Array([1, 2]));
const flush = () => vi.advanceTimersByTimeAsync(10_000);

describe('checkStore: отмена источника', () => {
  it('blob загружен, refs отменён — новый источник blob не запрашивает', async () => {
    const store = createCheckStore();
    const a = src(ct, aborted);
    store.verify(a, 0, attempt);
    await flush();
    const b = src(ct, () => Promise.resolve(refsJson));
    store.verify(b, 0, attempt);
    await flush();
    expect(a.blob).toHaveBeenCalledTimes(1);
    expect(b.blob).not.toHaveBeenCalled();
    expect(b.refs).toHaveBeenCalled();
  });

  it('blob отменён — новый источник запрашивает его заново; ошибки кадра нет', async () => {
    const store = createCheckStore();
    store.loadBlob(src(aborted, aborted), 0, attempt);
    await flush();
    expect(store.get(h)).toBeUndefined();
    const b = src(ct, aborted);
    store.loadBlob(b, 0, attempt);
    await flush();
    expect(b.blob).toHaveBeenCalledTimes(1);
    expect(store.get(h)?.blob).toHaveLength(2);
  });

  it('поздняя отмена старого источника (после старта нового) новую проверку не стирает', async () => {
    const store = createCheckStore();
    let lateAbort!: () => void;
    const a = src(ct, () => new Promise((_, r) => (lateAbort = () => r(new AbortedError()))));
    store.verify(a, 0, attempt);
    await flush();
    const b = src(ct, () => Promise.resolve(refsJson));
    store.verify(b, 0, attempt); // новый источник стартует, пока старый ещё ждёт
    await flush();
    lateAbort();
    await flush();
    store.verify(b, 0, attempt); // следующее событие того же источника: проверка не дублируется
    await flush();
    expect(b.refs).toHaveBeenCalledTimes(1);
    expect(b.blob).not.toHaveBeenCalled();
  });
});

describe('checkStore: blob в полёте у старого источника', () => {
  it('новый источник запрашивает свой blob; поздняя отмена старого его запись не стирает', async () => {
    const store = createCheckStore();
    let lateAbort!: () => void;
    const a = src(() => new Promise((_, r) => (lateAbort = () => r(new AbortedError()))), aborted);
    store.loadBlob(a, 0, attempt);
    const b = src(ct, aborted);
    store.loadBlob(b, 0, attempt);
    await flush();
    lateAbort();
    await flush();
    expect(b.blob).toHaveBeenCalledTimes(1);
    expect(store.get(h)?.blob).toHaveLength(2);
    const c = src(ct, aborted);
    store.verify(c, 0, attempt); // blob уже загружен: не запрашивается
    await flush();
    expect(c.blob).not.toHaveBeenCalled();
  });
});

describe('checkStore: настоящая ошибка', () => {
  for (const [name, err] of [['таймаут', new Error('request timed out')], ['HTTP', new Error('HTTP 500')]] as const) {
    it(`${name}: ошибка кадра записана, повторный loadBlob/verify blob не запрашивает`, async () => {
      const store = createCheckStore();
      const s = src(() => Promise.reject(err), ct);
      store.loadBlob(s, 0, attempt);
      store.verify(s, 0, attempt);
      await flush();
      expect(store.get(h)?.error).toBe(err.message);
      store.loadBlob(s, 0, attempt);
      store.verify(s, 0, attempt);
      await flush();
      expect(s.blob).toHaveBeenCalledTimes(1);
    });
  }
});

describe('checkStore: завершённая проверка и новый источник', () => {
  it('ошибка старого источника снимается, когда новый загрузил blob', async () => {
    const store = createCheckStore();
    store.loadBlob(src(() => Promise.reject(new Error('request timed out')), ct), 0, attempt);
    await flush();
    expect(store.get(h)?.error).toBe('request timed out');
    store.loadBlob(src(ct, ct), 0, attempt);
    await flush();
    expect(store.get(h)).toEqual({ blob: new Uint8Array([1, 2]), error: undefined });
  });

  it('вердикт есть — новый источник ни blob, ни refs не запрашивает', async () => {
    const store = createCheckStore();
    const a = src(ct, () => Promise.resolve(refsJson));
    store.verify(a, 0, attempt);
    await flush();
    await vi.waitFor(() => expect(store.get(h)?.result?.verdict).toBe('HASH_MISMATCH'));
    const b = src(ct, () => Promise.resolve(refsJson));
    store.verify(b, 0, attempt);
    await flush();
    expect(b.blob).not.toHaveBeenCalled();
    expect(b.refs).not.toHaveBeenCalled();
  });

  it('ошибка refs: тот же источник не повторяет (ни запрос, ни 5 повторов), новый пробует заново', async () => {
    const store = createCheckStore();
    const a = src(ct, () => Promise.reject(new Error('request timed out')));
    store.verify(a, 0, attempt);
    await flush();
    expect(store.get(h)?.error).toBe('request timed out');
    store.verify(a, 0, attempt);
    await flush();
    expect(a.refs).toHaveBeenCalledTimes(1);
    const b = src(ct, () => Promise.resolve(refsJson));
    store.verify(b, 0, attempt);
    await flush();
    expect(b.refs).toHaveBeenCalledTimes(1);
    expect(b.blob).not.toHaveBeenCalled();
  });

  it('refs не появились: тот же источник цикл 5 повторов заново не запускает', async () => {
    const store = createCheckStore();
    const a = src(ct, () => Promise.resolve(null));
    store.verify(a, 0, attempt);
    await flush();
    expect(a.refs).toHaveBeenCalledTimes(6);
    expect(store.get(h)?.error).toMatch(/not available/);
    store.verify(a, 0, attempt);
    await flush();
    expect(a.refs).toHaveBeenCalledTimes(6);
  });
});
