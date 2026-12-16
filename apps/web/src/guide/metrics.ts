import { useEffect, useState } from 'react';
import { summarizeMetrics, type MetricsSummary } from '@framemesh/protocol';
import { loadDefaultMetrics } from './guide.ts';

export type Metrics = { state: 'loading' } | { state: 'none' } | { state: 'error'; message: string } | { state: 'ok'; run: string; s: MetricsSummary };

/** Текст вместо таблицы, пока метрик нет; у `ok` — null. */
export const metricsNote = (m: Metrics): string | null =>
  m.state === 'ok' ? null : m.state === 'loading' ? 'Loading…' : m.state === 'none' ? 'No recorded run yet' : `Metrics unavailable: ${m.message}`;

/** Метрики записи по умолчанию (/guide и лендинг): один запрос на монтирование. */
export function useDefaultMetrics(): Metrics {
  const [m, setM] = useState<Metrics>({ state: 'loading' });
  useEffect(() => {
    loadDefaultMetrics().then(
      (r) => setM(r ? { state: 'ok', run: r.run, s: summarizeMetrics(r.rows) } : { state: 'none' }),
      (e: unknown) => setM({ state: 'error', message: e instanceof Error ? e.message : String(e) }),
    );
  }, []);
  return m;
}
