// Заголовок вкладки по странице. Чистый модуль: App ставит результат в document.title.
import type { Route } from './routes.ts';
import { jobTitle } from './ui/controls.ts';

const SITE = 'FrameMesh';

const NAMES: Record<Exclude<Route['name'], 'job' | 'replay'>, string> = {
  studio: 'Studio',
  guide: 'Guide',
  renders: 'Renders',
  network: 'Fleet & Network',
  addon: 'Blender add-on',
  'not-found': 'Page not found',
};

/** «Renders · FrameMesh»; у рендера и записи — их заголовок. */
export function pageTitle(route: Route): string {
  const name = route.name === 'job' ? jobTitle('live', route.id, null) : route.name === 'replay' ? jobTitle('replay', null, route.run) : NAMES[route.name];
  return `${name} · ${SITE}`;
}
