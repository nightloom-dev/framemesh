import { expect, test } from 'vitest';
import { pageTitle } from './page-title.ts';
import { matchRoute } from './routes.ts';

const title = (path: string) => pageTitle(matchRoute(path));

test('pageTitle: pages -> "name · FrameMesh"', () => {
  expect(['/studio', '/guide', '/renders', '/network', '/addon'].map(title)).toEqual([
    'Studio · FrameMesh',
    'Guide · FrameMesh',
    'Renders · FrameMesh',
    'Fleet & Network · FrameMesh',
    'Blender add-on · FrameMesh',
  ]);
  expect(title('/no/such/page')).toBe('Page not found · FrameMesh');
});

test('pageTitle: render -> scene name from browser history, "Render" without an entry; recording -> "Recording"', () => {
  const id = 'abcdefgh-1234-5678';
  const history = { getItem: () => JSON.stringify([{ job_id: id, scene: 'neon-fiber-crystal', created_at: '2026-12-18T21:00:00Z' }]) };
  expect(pageTitle(matchRoute(`/studio/${id}`), history)).toBe('Neon Fiber Crystal · FrameMesh');
  expect(pageTitle(matchRoute('/studio/other-job'), history)).toBe('Render · FrameMesh');
  expect(pageTitle(matchRoute(`/studio/${id}`), undefined)).toBe('Render · FrameMesh');
  expect(title('/recording/pudge-1')).toBe('Recording · FrameMesh');
  expect(title('/recording')).toBe('Recording · FrameMesh');
});
