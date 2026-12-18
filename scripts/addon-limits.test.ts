// The add-on and /guide rely on coordinator rejection texts and limits without importing it (another language,
// another module). This test ties the copies together: changing a text or limit in coordinator turns this test red
// instead of silently disabling the add-on hint or leaving stale numbers on /guide.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const read = (f: string) => readFileSync(join(import.meta.dirname, '..', f), 'utf8');
const coordinator = read('apps/coordinator/src/upload.ts') + read('apps/coordinator/src/server.ts');

test('every add-on HINTS key is the start of a coordinator rejection text', () => {
  const addon = read('addon/framemesh_addon.py');
  const table = addon.slice(addon.indexOf('HINTS = ('), addon.indexOf('\n)\n', addon.indexOf('HINTS = (')));
  const keys = [...table.matchAll(/^\s+\("([^"]+)",/gm)].map((m) => m[1]!);
  expect(keys.length).toBeGreaterThan(0);
  // a rejection in coordinator code is a string or template starting with the field name: 'spp must …', `frames must …`
  expect(keys.filter((k) => !new RegExp(`['\`]${k} `).test(coordinator))).toEqual([]);
});

test('limits on /guide equal the coordinator limits', () => {
  const limit = (name: string) => Number(new RegExp(`${name} = (\\d+)`).exec(coordinator)?.[1]);
  const text = /ADDON_LIMITS = '([^']+)'/.exec(read('apps/web/src/guide/guide.ts'))![1]!;
  expect(text).toContain(`up to ${limit('MAX_UPLOAD_FRAMES')} frames`);
  expect(text).toContain(`up to ${limit('MAX_UPLOAD_SPP')} Cycles samples`);
});
