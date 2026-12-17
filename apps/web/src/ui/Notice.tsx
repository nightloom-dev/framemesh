import type { ReactNode } from 'react';
import { WarningIcon } from './icons.tsx';

/** Блок состояния страницы — пусто, недоступно, не найдено: заголовок, одна строка, действия. */
export function Notice({ title, children, actions, tone, testid }: { title: string; children?: ReactNode; actions?: ReactNode; tone?: 'warn'; testid?: string }) {
  return (
    <section className="notice" data-tone={tone} data-testid={testid}>
      <h2>{tone === 'warn' && <WarningIcon />}{title}</h2>
      {children && <p>{children}</p>}
      {actions && <div className="notice-actions">{actions}</div>}
    </section>
  );
}
