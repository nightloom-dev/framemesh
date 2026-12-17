import { useEffect, type ReactNode } from 'react';
import { Guide } from './guide/Guide.tsx';
import { interceptLinks, useRoute } from './nav.tsx';
import { NetworkProvider } from './network.tsx';
import { pageTitle } from './page-title.ts';
import { legacyRedirect, type Route } from './routes.ts';
import { Addon } from './pages/Addon.tsx';
import { JobPage } from './pages/JobPage.tsx';
import { Landing } from './pages/Landing.tsx';
import { Network } from './pages/Network.tsx';
import { NewRender } from './pages/NewRender.tsx';
import { NotFound } from './pages/NotFound.tsx';
import { Overview } from './pages/Overview.tsx';
import { Renders } from './pages/Renders.tsx';
import { parseSpeed } from './session-logic.ts';
import { AppShell, SiteHeader } from './shell/AppShell.tsx';

function Page({ route, search }: { route: Route; search: string }): ReactNode {
  switch (route.name) {
    case 'landing': return <Landing />;
    case 'guide': return <Guide />;
    case 'overview': return <Overview />;
    case 'new': return <NewRender />;
    case 'renders': return <Renders />;
    case 'job': return <JobPage mode="live" jobId={route.id} />;
    case 'replay': return <JobPage mode="replay" run={route.run} speed={parseSpeed(search)} />;
    case 'network': return <Network />;
    case 'addon': return <Addon />;
    case 'not-found': return <NotFound />;
  }
}

const IN_APP = new Set<Route['name']>(['overview', 'new', 'renders', 'job', 'replay', 'network', 'addon']);

export function App() {
  useEffect(interceptLinks, []);
  const { route, search } = useRoute();
  // старые ссылки `/?mode=replay`, `/?job=<id>`: заменяются новым адресом, страница не рисуется
  const legacy = route.name === 'landing' ? legacyRedirect(search) : null;
  useEffect(() => {
    if (legacy) location.replace(legacy);
  }, [legacy]);
  const title = pageTitle(route);
  useEffect(() => {
    document.title = title;
  }, [title]);
  if (legacy) return null;
  const page = <Page route={route} search={search} />;
  // сеть — только в приложении и не в Replay: запись не шлёт запросов к /api и /ws (AC-26)
  return (
    <NetworkProvider enabled={IN_APP.has(route.name) && route.name !== 'replay'}>
      {IN_APP.has(route.name) ? <AppShell route={route}>{page}</AppShell> : <><SiteHeader route={route} />{page}</>}
    </NetworkProvider>
  );
}
