import { useEffect, useRef, type ReactNode } from 'react';
import { formatCkb, formatCkbShort, shortHex } from '../format.ts';
import { useNetwork } from '../network.tsx';
import type { Route } from '../routes.ts';
import { artistChannel, networkBadge } from '../ui/channel.ts';
import './shell.css';

const MENU: { href: string; label: string; testid: string; on: (r: Route) => boolean }[] = [
  { href: '/app', label: 'Overview', testid: 'nav-overview', on: (r) => r.name === 'overview' },
  { href: '/app/new', label: 'New render', testid: 'nav-new', on: (r) => r.name === 'new' },
  { href: '/app/renders', label: 'Renders', testid: 'nav-renders', on: (r) => r.name === 'renders' || r.name === 'job' || r.name === 'replay' },
  { href: '/app/network', label: 'Network', testid: 'nav-network', on: (r) => r.name === 'network' },
  { href: '/app/addon', label: 'Blender add-on', testid: 'nav-addon', on: (r) => r.name === 'addon' },
  { href: '/guide', label: "Judges' guide", testid: 'nav-guide', on: () => false },
];

/** Ширина затухания у правого края меню на узком экране; столько же — в shell.css. */
const NAV_FADE = 32;

/** Шапка сайта для `/`, `/guide` и «не найдено»: бренд, Guide, Launch app. */
export function SiteHeader({ route }: { route: Route }) {
  return (
    <header className="header" data-testid="site-header">
      <a className="brand" href="/">FrameMesh</a>
      <nav className="nav">
        <a href="/guide" aria-current={route.name === 'guide' ? 'page' : undefined}>Guide</a>
        <a className="button" href="/app">Launch app</a>
      </nav>
    </header>
  );
}

/** Оболочка `/app/*`: меню разделов, значок режима и сети, баланс канала Artist, аккаунт (SPEC §11: сторона художника симулирована). */
export function AppShell({ route, children }: { route: Route; children: ReactNode }) {
  const replay = route.name === 'replay';
  const { network, down } = useNetwork();
  const { text, simulated, muted } = networkBadge(replay ? 'replay' : 'live', network, down);
  const { balance } = artistChannel(network);
  const artist = network?.nodes.find((n) => n.role === 'artist');
  // узкий экран: меню — одна прокручиваемая строка; текущий пункт подводим в видимую часть (у края — затухание)
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const box = nav.current;
    const cur = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !cur) return;
    const b = box.getBoundingClientRect();
    const c = cur.getBoundingClientRect();
    if (c.left < b.left) box.scrollLeft += c.left - b.left - 8;
    else if (c.right > b.right - NAV_FADE) box.scrollLeft += c.right - b.right + NAV_FADE;
  }, [route.name]);
  return (
    <div className="shell">
      <header className="header shell-top">
        <a className="brand" href="/">FrameMesh</a>
        <span className={replay ? 'badge replay' : muted ? 'badge muted' : 'badge live'} data-testid="mode-badge" data-simulated={simulated ? 'true' : undefined}>
          <span data-testid="network-badge">{text}</span>
        </span>
        <span className="shell-account">
          {!replay && (
            <span data-testid="artist-balance" title={balance == null ? undefined : `${formatCkb(balance)} CKB`}>
              <span className="shell-label">Artist balance: </span><span className="num">{balance == null ? '—' : formatCkbShort(balance)}</span> CKB
            </span>
          )}
          <span className="shell-who" data-testid="account">Demo artist · simulated{artist && !replay && <> <span className="num" title={artist.node_id}>{shortHex(artist.node_id)}</span></>}</span>
        </span>
      </header>
      <nav ref={nav} className="shell-nav" aria-label="App" data-testid="app-nav">
        {MENU.map((m) => (
          <a key={m.href} href={m.href} data-testid={m.testid} aria-current={m.on(route) ? 'page' : undefined}>{m.label}</a>
        ))}
      </nav>
      <div className="shell-body">{children}</div>
    </div>
  );
}
