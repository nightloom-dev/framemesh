// Заголовок вкладки по странице. Чистый модуль: App ставит результат в document.title.
import type { Route } from './routes.ts';
import { jobTitle } from './ui/controls.ts';

const SITE = 'FrameMesh';

const NAMES: Record<Exclude<Route['name'], 'landing' | 'job' | 'replay'>, string> = {
  guide: 'Guide',
  overview: 'Overview',
  new: 'New render',
  renders: 'Renders',
  network: 'Network',
  addon: 'Blender add-on',
  'not-found': 'Page not found',
};

/** «Renders · FrameMesh»; у джоба и записи — их заголовок; у лендинга — имя сайта. */
export function pageTitle(route: Route): string {
  if (route.name === 'landing') return SITE;
  const name = route.name === 'job' ? jobTitle('live', route.id, null) : route.name === 'replay' ? jobTitle('replay', null, route.run) : NAMES[route.name];
  return `${name} · ${SITE}`;
}
