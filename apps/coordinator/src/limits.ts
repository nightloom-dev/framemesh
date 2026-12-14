// Small load limits of the HTTP shell (SPEC 6.4): a rate limit per client key, and the client key itself.
import type { IncomingMessage } from 'node:http';

export interface RateLimiter {
  /** true = the call is allowed and counted; false = over the limit */
  take(key: string): boolean;
}

/** At most `max` calls per `windowMs` per key (fixed window). `now` is injectable; tests use fake timers. */
export function createRateLimiter(o: { max: number; windowMs: number; now?: () => number }): RateLimiter {
  const now = o.now ?? Date.now;
  const seen = new Map<string, { start: number; n: number }>();
  return {
    take(key) {
      const t = now();
      // ponytail: expired windows are swept only when the map grows; fine for a demo server
      if (seen.size > 10_000) for (const [k, w] of seen) if (t - w.start >= o.windowMs) seen.delete(k);
      const w = seen.get(key);
      if (!w || t - w.start >= o.windowMs) {
        seen.set(key, { start: t, n: 1 });
        return true;
      }
      return ++w.n <= o.max;
    },
  };
}

/**
 * The address a limit is keyed on. The coordinator sits behind Caddy, so the socket peer is always the proxy; with
 * `trustProxy` the last X-Forwarded-For entry is used (the one Caddy appended: what the client sent before it is not trusted).
 * The worker WebSocket checks use `socket.remoteAddress` as before.
 */
export function clientKey(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const h = req.headers['x-forwarded-for'];
    const last = (Array.isArray(h) ? h.join(',') : h)?.split(',').pop()?.trim();
    if (last) return last.slice(0, 64);
  }
  return req.socket.remoteAddress ?? '?';
}
