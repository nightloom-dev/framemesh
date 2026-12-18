import { useEffect, useState, type ReactNode } from 'react';
import { parseSteps, STEP_COUNT, STEPS_KEY } from '../guide/guide.ts';
import { useNetwork } from '../network.tsx';
import { isStudio, type Route } from '../routes.ts';
import { networkBadge } from '../ui/channel.ts';
import { ChannelChip } from './ChannelChip.tsx';
import './shell.css';

const LAST_STUDIO = 'framemesh.studio.last';

/** Вкладка Studio ведёт на последний экран Studio в этой вкладке браузера (рендер, запись или новый рендер). */
function useStudioHref(route: Route): string {
  const here = isStudio(route) ? location.pathname + location.search : null;
  useEffect(() => {
    if (here) sessionStorage.setItem(LAST_STUDIO, here);
  }, [here]);
  return here ?? sessionStorage.getItem(LAST_STUDIO) ?? '/studio';
}

/** Шапка и тело всех страниц: бренд, вкладки, чип Channel, значок сети или записи, Guide со счётчиком шагов. Логина нет: сторона художника симулирована (SPEC §11). */
export function AppShell({ route, children }: { route: Route; children: ReactNode }) {
  const replay = route.name === 'replay';
  const { network, down } = useNetwork();
  const { text, simulated, muted } = networkBadge(replay ? 'replay' : 'live', network, down);
  const studio = useStudioHref(route);
  const [done, setDone] = useState(0);
  useEffect(() => setDone(parseSteps(localStorage.getItem(STEPS_KEY)).filter(Boolean).length), [route]);
  const tabs = [
    { href: studio, label: 'Studio', testid: 'nav-studio', on: isStudio(route) },
    { href: '/renders', label: 'Renders', testid: 'nav-renders', on: route.name === 'renders' },
    { href: '/network', label: 'Fleet & Network', testid: 'nav-network', on: route.name === 'network' },
    { href: '/addon', label: 'Add-on', testid: 'nav-addon', on: route.name === 'addon' },
  ];
  return (
    <div className="shell" data-fit={isStudio(route) ? 'true' : undefined}>
      <header className="header shell-top" data-testid="site-header">
        <a className="brand" href="/studio">FrameMesh</a>
        <nav className="shell-nav" aria-label="Sections" data-testid="app-nav">
          {tabs.map((t) => (
            <a key={t.testid} href={t.href} data-testid={t.testid} aria-current={t.on ? 'page' : undefined}>{t.label}</a>
          ))}
        </nav>
        <div className="shell-right">
          {!replay && <ChannelChip />}
          <span className={replay ? 'badge replay' : muted ? 'badge muted' : 'badge live'} data-testid="mode-badge" data-simulated={simulated ? 'true' : undefined}>
            <span data-testid="network-badge">{text}</span>
          </span>
          {replay && <a className="button small" href="/studio" data-testid="exit-recording">Exit recording</a>}
          <a className="button" href="/guide" data-testid="nav-guide" aria-current={route.name === 'guide' ? 'page' : undefined}>
            Guide <span className="num muted">{done} / {STEP_COUNT}</span>
          </a>
        </div>
      </header>
      <div className="shell-body">{children}</div>
    </div>
  );
}
