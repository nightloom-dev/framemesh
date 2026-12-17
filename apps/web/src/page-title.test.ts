import { expect, test } from 'vitest';
import { pageTitle } from './page-title.ts';
import { matchRoute } from './routes.ts';

const title = (path: string) => pageTitle(matchRoute(path));

test('pageTitle: страницы приложения и /guide — «имя · FrameMesh», лендинг — имя сайта', () => {
  expect(title('/')).toBe('FrameMesh');
  expect(['/guide', '/app', '/app/new', '/app/renders', '/app/network', '/app/addon'].map(title)).toEqual([
    'Guide · FrameMesh',
    'Overview · FrameMesh',
    'New render · FrameMesh',
    'Renders · FrameMesh',
    'Network · FrameMesh',
    'Blender add-on · FrameMesh',
  ]);
  expect(title('/no/such/page')).toBe('Page not found · FrameMesh');
});

test('pageTitle: джоб и запись — заголовок их страницы', () => {
  expect(title('/app/renders/abcdefgh-1234-5678')).toBe('Render abcdefgh…5678 · FrameMesh');
  expect(title('/app/replay/pudge-1')).toBe('Recorded run pudge-1 · FrameMesh');
  expect(title('/app/replay')).toBe('Recorded run · FrameMesh');
});
