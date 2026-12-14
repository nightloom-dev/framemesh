import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

/** A missing file is `undefined`; a file that does not parse is an error (never silently start from nothing: a hash would be lost). */
export function readState<T>(path: string): T | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`state file ${path} is not valid JSON; fix or remove it by hand`);
  }
}

/** Write to a neighbour file and rename: a crash leaves the old or the new content, never half. */
export function writeState(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1));
  renameSync(tmp, path);
}

/** locks this process holds now: our own pid in a lock file is ours only if it is in here */
const held = new Set<string>();

/**
 * One process per state file: a second one would not see the first one's pending transactions and would double-send.
 * The lock is `<file>.lock` holding the pid. A lock of a dead process, or an empty or unreadable one left by a crash, is taken over.
 * Returns the release function (a second call does nothing: by then the lock may be someone else's).
 */
export function lockState(stateFile: string): () => void {
  const path = `${stateFile}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  for (;;) {
    try {
      const fd = openSync(path, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      held.add(path);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held.delete(path);
        try {
          unlinkSync(path);
        } catch {
          // already gone
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const pid = Number.parseInt(readFileSync(path, 'utf8'), 10);
      // our own pid that this process did not write is a previous life: pids repeat when a container restarts
      let alive = Number.isInteger(pid) && pid > 0 && (pid !== process.pid || held.has(path));
      if (alive && pid !== process.pid) {
        try {
          process.kill(pid, 0);
        } catch (e) {
          alive = (e as NodeJS.ErrnoException).code === 'EPERM';
        }
      }
      if (alive) throw new Error(`another process holds ${path}; remove it only if none is running`, { cause: err });
      unlinkSync(path); // left by a process that died
    }
  }
}

export async function withRunLock<T>(stateFile: string, fn: () => Promise<T>): Promise<T> {
  const release = lockState(stateFile);
  try {
    return await fn();
  } finally {
    release();
  }
}
