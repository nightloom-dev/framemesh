import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fixtures } from '@framemesh/protocol/fixtures';
import { isNetworkInfo, pollNetwork, type NetworkState } from './network.tsx';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const net = fixtures.networkInfo;

it('форма ответа: null, не объект, nodes или channels не массив — не сеть', () => {
  expect([null, 'html', {}, { nodes: [], channels: 1 }, { nodes: 1, channels: [] }].map(isNetworkInfo)).toEqual([false, false, false, false, false]);
  expect(isNetworkInfo(net)).toBe(true);
});

it('ответ null — down и повтор через 5 с; следующий ответ с данными снимает down', async () => {
  let state: NetworkState = { network: null, down: false };
  const answers = [null, net];
  const get = vi.fn(async () => answers.shift());
  const stop = pollNetwork(get, (u) => (state = u(state)));
  await vi.advanceTimersByTimeAsync(0);
  expect(state).toEqual({ network: null, down: true });
  await vi.advanceTimersByTimeAsync(4_999);
  expect(get).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(get).toHaveBeenCalledTimes(2);
  expect(state).toEqual({ network: net, down: false });
  stop();
});

it('stop() прерывает запрос в полёте; состояние после него не меняется', async () => {
  let state: NetworkState = { network: null, down: false };
  let signal: AbortSignal | undefined;
  const get = vi.fn((s: AbortSignal) => {
    signal = s;
    return new Promise<unknown>(() => {});
  });
  const stop = pollNetwork(get, (u) => (state = u(state)));
  await vi.advanceTimersByTimeAsync(0);
  expect(signal?.aborted).toBe(false);
  stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(signal?.aborted).toBe(true);
  expect(state).toEqual({ network: null, down: false });
});
