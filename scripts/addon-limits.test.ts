// Add-on и /guide опираются на тексты отказов и пределы coordinator, не импортируя его (другой язык, другой
// модуль). Тест связывает копии: правка текста или предела у coordinator краснит гейт, а не молча отключает
// подсказку add-on и не оставляет на /guide устаревшие числа.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const read = (f: string) => readFileSync(join(import.meta.dirname, '..', f), 'utf8');
const coordinator = read('apps/coordinator/src/upload.ts') + read('apps/coordinator/src/server.ts');

test('каждый ключ HINTS add-on — начало текста отказа coordinator', () => {
  const addon = read('addon/framemesh_addon.py');
  const table = addon.slice(addon.indexOf('HINTS = ('), addon.indexOf('\n)\n', addon.indexOf('HINTS = (')));
  const keys = [...table.matchAll(/^\s+\("([^"]+)",/gm)].map((m) => m[1]!);
  expect(keys.length).toBeGreaterThan(0);
  // отказ в коде coordinator — строка или шаблон, начинающиеся с имени поля: 'spp must …', `frames must …`
  expect(keys.filter((k) => !new RegExp(`['\`]${k} `).test(coordinator))).toEqual([]);
});

test('пределы на /guide равны пределам coordinator', () => {
  const limit = (name: string) => Number(new RegExp(`${name} = (\\d+)`).exec(coordinator)?.[1]);
  const text = /ADDON_LIMITS = '([^']+)'/.exec(read('apps/web/src/guide/guide.ts'))![1]!;
  expect(text).toContain(`up to ${limit('MAX_UPLOAD_FRAMES')} frames`);
  expect(text).toContain(`up to ${limit('MAX_UPLOAD_SPP')} Cycles samples`);
});
