import { replayHref } from '../routes.ts';

/** Единое состояние «стенд недоступен» вместо выключенных панелей (ADR-0021). */
export function StandOffline() {
  return (
    <section className="panel" data-testid="stand-offline">
      <h2>Live stand is offline</h2>
      <p>The coordinator is unreachable, retrying. You can still <a href={replayHref()}>watch a recorded run</a>.</p>
    </section>
  );
}
