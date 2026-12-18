import { statusTone, statusWord, type Tone } from './status.ts';

/** Статус словом, без точки (SPEC §10). Заглавную ставит css: в тексте слово строчными. Красным — только `danger`. */
export function Status({ value, tone, testid }: { value: string; tone?: Tone; testid?: string }) {
  return (
    <span className="status" data-tone={tone ?? statusTone(value)}>
      <span data-testid={testid}>{statusWord(value)}</span>
    </span>
  );
}
