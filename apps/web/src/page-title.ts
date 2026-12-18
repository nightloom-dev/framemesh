// Tab title per page. Pure module: App puts the result into document.title.
import { loadRenders } from './renders-history.ts';
import type { Route } from './routes.ts';
import { jobTitle } from './ui/controls.ts';

const SITE = 'FrameMesh';

const NAMES: Record<Exclude<Route['name'], 'job' | 'replay' | 'landing'>, string> = {
  studio: 'Studio',
  guide: 'Guide',
  renders: 'Renders',
  network: 'Fleet & Network',
  addon: 'Blender add-on',
  'not-found': 'Page not found',
};

const browserHistory = typeof localStorage === 'undefined' ? undefined : localStorage;

/** "Renders · FrameMesh"; a render gets its readable name (the scene from this browser's history, SPEC §15.4), a recording gets "Recording". */
export function pageTitle(route: Route, history: Pick<Storage, 'getItem'> | undefined = browserHistory): string {
  if (route.name === 'landing') return `${SITE} — Blender renders paid frame by frame`;
  const scene = route.name === 'job' && history ? loadRenders(history).find((e) => e.job_id === route.id)?.scene : null;
  const name = route.name === 'job' ? jobTitle('live', scene) : route.name === 'replay' ? jobTitle('replay', null) : NAMES[route.name];
  return `${name} · ${SITE}`;
}
