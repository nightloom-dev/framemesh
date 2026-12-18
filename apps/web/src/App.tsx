import { useEffect, type ReactNode } from 'react';
import { Guide } from './guide/Guide.tsx';
import { interceptLinks, useRoute } from './nav.tsx';
import { NetworkProvider } from './network.tsx';
import { pageTitle } from './page-title.ts';
import { legacyRedirect, type Route } from './routes.ts';
import { Addon } from './pages/Addon.tsx';
import { Landing } from './pages/Landing.tsx';
import { Network } from './pages/Network.tsx';
import { NotFound } from './pages/NotFound.tsx';
import { Renders } from './pages/Renders.tsx';
import { Studio } from './pages/Studio.tsx';
import { AppShell } from './shell/AppShell.tsx';

function Page({ route, search }: { route: Route; search: string }): ReactNode {
  switch (route.name) {
    case 'landing': return <Landing />;
    case 'studio':
    case 'job':
    case 'replay': return <Studio route={route} search={search} />;
    case 'guide': return <Guide />;
    case 'renders': return <Renders />;
    case 'network': return <Network />;
    case 'addon': return <Addon />;
    case 'not-found': return <NotFound />;
  }
}

export function App() {
  useEffect(interceptLinks, []);
  const { route, search } = useRoute();
  // legacy URLs (`/`, `/app*`, `/?mode=replay`, `/?job=<id>`): replaced with the new one, nothing is rendered
  const legacy = route.name === 'not-found' || route.name === 'landing' ? legacyRedirect(location.pathname, search) : null;
  useEffect(() => {
    if (legacy) location.replace(legacy);
  }, [legacy]);
  const title = pageTitle(route);
  useEffect(() => {
    document.title = title;
  }, [title]);
  if (legacy) return null;
  // landing page: outside the app shell, no /api requests
  if (route.name === 'landing') return <Landing />;
  // a recording sends no requests to /api or /ws (AC-26)
  return (
    <NetworkProvider enabled={route.name !== 'replay'}>
      <AppShell route={route}><Page route={route} search={search} /></AppShell>
    </NetworkProvider>
  );
}
