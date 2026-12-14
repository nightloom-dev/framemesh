import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { clientKey, createRateLimiter } from './limits.ts';

describe('createRateLimiter', () => {
  it('allows max calls per window and per key, then the window reopens (fake clock)', () => {
    vi.useFakeTimers();
    try {
      const l = createRateLimiter({ max: 2, windowMs: 60_000 });
      expect([l.take('a'), l.take('a'), l.take('a')]).toEqual([true, true, false]);
      expect(l.take('b')).toBe(true); // another address has its own budget
      vi.advanceTimersByTime(59_999);
      expect(l.take('a')).toBe(false);
      vi.advanceTimersByTime(1);
      expect(l.take('a')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('clientKey', () => {
  const req = (xff?: string | string[]) => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: '10.0.0.9' } }) as unknown as IncomingMessage;
  it('is the socket peer unless the proxy is trusted; then the last entry, which the client cannot forge', () => {
    expect(clientKey(req('1.1.1.1'), false)).toBe('10.0.0.9');
    expect(clientKey(req('6.6.6.6, 1.1.1.1'), true)).toBe('1.1.1.1');
    expect(clientKey(req(), true)).toBe('10.0.0.9');
  });
});
