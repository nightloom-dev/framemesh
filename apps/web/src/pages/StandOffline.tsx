import { replayHref } from '../routes.ts';
import { Notice } from '../ui/Notice.tsx';

/** Single "stand unavailable" state instead of disabled panels (ADR-0021): one sentence, one action: the recording. */
export function StandOffline() {
  return (
    <Notice tone="warn" testid="stand-offline" title="Live stand is offline" actions={<a className="button raised" href={replayHref()}>Watch a recording</a>}>
      This page keeps retrying.
    </Notice>
  );
}
