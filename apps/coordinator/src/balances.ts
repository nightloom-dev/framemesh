// `balances` events of a job (SPEC 6.2): read when the job starts, after every frame_paid and at its end.
// At most one read in flight per job; payments that arrive during a read cause exactly one more read.
import type { JobEvent, Shannons, WorkerId } from '@framemesh/protocol';

export interface BalancesPublisherOptions {
  read(): Promise<{ artist: Shannons; hub: Shannons; workers: Record<WorkerId, Shannons> }>;
  /** publishes into the job's event stream; a job that does not exist makes it a no-op */
  publish(job_id: string, e: { type: 'balances'; artist: Shannons; hub: Shannons; workers: Record<WorkerId, Shannons> }): void;
  log(msg: string): void;
}

const FINAL = ['done', 'failed', 'cancelled'];

/** Returns the job's event handler (feed it the job's events); `stop()` silences every job (shutdown). */
export function createBalancesPublisher(o: BalancesPublisherOptions) {
  let stopped = false;
  return {
    stop() {
      stopped = true;
    },
    track(job_id: string): (e: JobEvent) => void {
      let inflight = false;
      let again = false; // a payment arrived during a read: exactly one more read afterwards
      let ending = false; // the job reached a final state: the next read is the last one
      let started = false; // `running` comes again after a resume: only the first one counts
      let closed = false; // the last event is out (or its read failed): nothing more
      const run = (last: boolean) => {
        if (stopped) return; // a re-read that was waiting for the previous one is dropped
        inflight = true;
        o.read().then(
          (b) => {
            if (!stopped) o.publish(job_id, { type: 'balances', ...b });
          },
          () => o.log('balances read failed'),
        ).finally(() => {
          inflight = false;
          if (last) closed = true;
          else if (again || ending) {
            again = false;
            run(ending);
          }
        });
      };
      const request = () => {
        if (closed || stopped) return;
        if (inflight) again = true;
        else run(ending);
      };
      return (e) => {
        if (e.type === 'job_state' && FINAL.includes(e.status)) {
          ending = true;
          request();
        } else if (!ending && e.type === 'frame_paid') request();
        else if (!ending && !started && e.type === 'job_state' && e.status === 'running') {
          started = true;
          request();
        }
      };
    },
  };
}
