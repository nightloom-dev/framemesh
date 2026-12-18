/** `.status[data-tone]`: status has no color except for errors (`danger` is red text). Other tones are for callers and have no styling. */
export type Tone = 'ok' | 'danger' | 'warn' | 'active' | 'neutral';

/** One word per render state on every screen (SPEC §10): draft → running → paused → complete, plus stopped. */
const WORDS = new Map<string, string>([
  ['queued', 'running'],
  ['done', 'complete'],
  ['cancelled', 'stopped'],
]);

/** Status word in lowercase (CSS capitalizes it); an unknown word passes through as is. */
export const statusWord = (status: string): string => WORDS.get(status) ?? status;

/** Only an error is red. */
export const statusTone = (status: string | null | undefined): Tone => (status === 'failed' || status === 'error' ? 'danger' : 'neutral');
