import type { NetworkInfo, WorkerId } from '@framemesh/protocol';
import { formatCkb, formatCkbShort, workerLabel } from '../format.ts';
import type { Balances } from '../state/job.ts';
import { stripBalance } from './network-strip.ts';
import { ROLES } from './topology.ts';
import './network-strip.css';

export interface NetworkStripProps {
  network: NetworkInfo | null;
  /** /api/network недоступен */
  down: boolean;
  /** балансы джоба; null — берутся из сети */
  balances: Balances | null;
  /** воркеры, отрезанные Circuit Breaker */
  cut: readonly WorkerId[];
  status: string | null;
}

/** Пять нод и их балансы в строке джоба, все с четырьмя знаками; каналы, funding tx и пиры — на /app/network. */
export function NetworkStrip({ network, down, balances, cut, status }: NetworkStripProps) {
  return (
    <section className="panel network-strip" data-testid="network-strip" data-status={status ?? ''}>
      <h2>Network</h2>
      {!network ? (
        <p className="muted">{down ? 'Coordinator is unreachable. Retrying…' : 'Waiting for network info…'}</p>
      ) : (
        <ul className="stats">
          {ROLES.map((role) => {
            const v = stripBalance(role, network, balances);
            const isCut = (cut as readonly string[]).includes(role);
            return (
              <li key={role} className="stat" data-testid={`node-${role}`} data-cut={isCut ? 'true' : undefined}>
                <span className="stat-label">{role === 'artist' || role === 'hub' ? role[0]!.toUpperCase() + role.slice(1) : workerLabel(role)}</span>
                <span className="stat-value num" title={v == null ? undefined : `${formatCkb(v)} CKB`}>{v == null ? '—' : `${formatCkbShort(v, 4)} CKB`}</span>
                {isCut && <span className="stat-note">Cut off</span>}
              </li>
            );
          })}
        </ul>
      )}
      <p className="strip-more"><a href="/app/network">Channels and funding transactions</a></p>
    </section>
  );
}
