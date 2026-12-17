/** Тон точки состояния (`.status[data-tone]`): статусы джоба, anchor и строк списка рендеров. */
export type Tone = 'ok' | 'danger' | 'warn' | 'active' | 'neutral';

const TONES = new Map<string, Tone>([
  ['done', 'ok'],
  ['committed', 'ok'],
  ['failed', 'danger'],
  ['paused', 'warn'],
  ['pending', 'warn'],
  ['running', 'active'],
]);

/** Неизвестное слово, очередь, отмена и «нет статуса» — нейтральная точка: цвет несёт только известное состояние. */
export const statusTone = (status: string | null | undefined): Tone => (status != null && TONES.get(status)) || 'neutral';
