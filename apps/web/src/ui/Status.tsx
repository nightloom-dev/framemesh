import { statusTone, type Tone } from './status.ts';

/** Точка состояния и слово. Слово выводится как пришло (тесты и API ждут `running`, `done`…); заглавную ставит css. */
export function Status({ value, tone, testid }: { value: string; tone?: Tone; testid?: string }) {
  return (
    <span className="status" data-tone={tone ?? statusTone(value)}>
      <span data-testid={testid}>{value}</span>
    </span>
  );
}
