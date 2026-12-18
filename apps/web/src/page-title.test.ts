import { expect, test } from 'vitest';
import { pageTitle } from './page-title.ts';
import { matchRoute } from './routes.ts';

const title = (path: string) => pageTitle(matchRoute(path));

test('pageTitle: страницы — «имя · FrameMesh»', () => {
  expect(['/studio', '/guide', '/renders', '/network', '/addon'].map(title)).toEqual([
    'Studio · FrameMesh',
    'Guide · FrameMesh',
    'Renders · FrameMesh',
    'Fleet & Network · FrameMesh',
    'Blender add-on · FrameMesh',
  ]);
  expect(title('/no/such/page')).toBe('Page not found · FrameMesh');
});

test('pageTitle: рендер и запись — заголовок их страницы', () => {
  expect(title('/studio/abcdefgh-1234-5678')).toBe('Render abcdefgh…5678 · FrameMesh');
  expect(title('/recording/pudge-1')).toBe('Recorded run pudge-1 · FrameMesh');
  expect(title('/recording')).toBe('Recorded run · FrameMesh');
});
