import { useEffect, useState, type ReactNode } from 'react';
import { parseSteps, STEP_COUNT, STEPS_KEY } from '../guide/guide.ts';
import { useNetwork } from '../network.tsx';
import { isStudio, type Route } from '../routes.ts';
import { networkBadge } from '../ui/channel.ts';
import { ChannelChip } from './ChannelChip.tsx';
import './shell.css';

const LAST_STUDIO = 'framemesh.studio.last';

/** The Studio tab leads to the last Studio screen in this browser tab (render, recording or new render). */
function useStudioHref(route: Route): string {
  const here = isStudio(route) ? location.pathname + location.search : null;
  useEffect(() => {
    if (here) sessionStorage.setItem(LAST_STUDIO, here);
  }, [here]);
  return here ?? sessionStorage.getItem(LAST_STUDIO) ?? '/studio';
}

/** Logo mark (SPEC §13): three bars (empty, half, filled); black and white. */
const Logo = () => (
  <svg width="18" height="16" viewBox="0 0 18 16" fill="currentColor" aria-hidden="true">
    <path d="M.5.5h3v15h-3zM7.5.5h3v15h-3z" fill="none" stroke="currentColor" />
    <path d="M7 8h4v8H7zM14 0h4v16h-4z" />
  </svg>
);

/** Header and body of every page: logo mark, text tabs, the Channel chip (the only amount in the header), network or recording mode, Guide with a step counter. */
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
        <a className="brand" href="/studio"><Logo />FrameMesh</a>
        <nav className="shell-nav" aria-label="Sections" data-testid="app-nav">
          {tabs.map((t) => (
            <a key={t.testid} href={t.href} data-testid={t.testid} aria-current={t.on ? 'page' : undefined}>{t.label}</a>
          ))}
        </nav>
        <div className="shell-right">
          {!replay && <ChannelChip />}
          <span className="shell-mode" data-testid="mode-badge" data-muted={muted ? 'true' : undefined} data-simulated={simulated ? 'true' : undefined}>
            <span data-testid="network-badge">{text}</span>
          </span>
          {replay && <a className="button raised" href="/studio" data-testid="exit-recording">Exit recording</a>}
          <a className="button raised" href="/guide" data-testid="nav-guide" aria-current={route.name === 'guide' ? 'page' : undefined}>
            Guide <span className="num muted">{done} / {STEP_COUNT}</span>
          </a>
        </div>
      </header>
      <div className="shell-body">{children}</div>
    </div>
  );
}
