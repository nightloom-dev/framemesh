import { replayHref } from '../routes.ts';
import { Notice } from '../ui/Notice.tsx';

/** Единое состояние «стенд недоступен» вместо выключенных панелей (ADR-0021). Ссылка в блоке одна — на запись. */
export function StandOffline() {
  return (
    <Notice tone="warn" testid="stand-offline" title="Live stand is offline" actions={<a className="button" href={replayHref()}>Watch a recorded run</a>}>
      The coordinator is not answering; this page keeps retrying. A recorded run plays without the stand.
    </Notice>
  );
}
