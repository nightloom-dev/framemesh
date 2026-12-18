import { statusTone, statusWord, type Tone } from './status.ts';

/** Status as a word, no dot (SPEC §10). CSS capitalizes it; the text is lowercase. Only `danger` is red. */
export function Status({ value, tone, testid }: { value: string; tone?: Tone; testid?: string }) {
  return (
    <span className="status" data-tone={tone ?? statusTone(value)}>
      <span data-testid={testid}>{statusWord(value)}</span>
    </span>
  );
}
