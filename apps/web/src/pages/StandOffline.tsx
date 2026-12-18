import { replayHref } from '../routes.ts';
import { Notice } from '../ui/Notice.tsx';

/** Единое состояние «стенд недоступен» вместо выключенных панелей (ADR-0021): одна фраза, одно действие — запись. */
export function StandOffline() {
  return (
    <Notice tone="warn" testid="stand-offline" title="Live stand is offline" actions={<a className="button raised" href={replayHref()}>Watch a recording</a>}>
      This page keeps retrying.
    </Notice>
  );
}
