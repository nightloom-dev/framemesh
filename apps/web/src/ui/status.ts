/** `.status[data-tone]`: цвета у статуса нет, кроме ошибки (`danger` — красный текст). Остальные тоны — для вызывающих, без вида. */
export type Tone = 'ok' | 'danger' | 'warn' | 'active' | 'neutral';

/** Одно слово на состояние рендера на всех экранах (SPEC §10): draft → running → paused → complete, отдельно stopped. */
const WORDS = new Map<string, string>([
  ['queued', 'running'],
  ['done', 'complete'],
  ['cancelled', 'stopped'],
]);

/** Слово статуса строчными (заглавную ставит css); незнакомое слово — как пришло. */
export const statusWord = (status: string): string => WORDS.get(status) ?? status;

/** Красным — только ошибка. */
export const statusTone = (status: string | null | undefined): Tone => (status === 'failed' || status === 'error' ? 'danger' : 'neutral');
