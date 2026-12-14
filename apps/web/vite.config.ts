import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';

const addon = new URL('../../addon/framemesh_addon.py', import.meta.url);

// .env лежит в корне репо
export default defineConfig(({ mode }) => {
  const target = loadEnv(mode, '../..', '').COORDINATOR_URL || 'http://localhost:8080';
  return {
    plugins: [
      {
        name: 'framemesh-addon', // add-on отдаётся статикой без копии в git
        configureServer: (s) => void s.middlewares.use('/framemesh_addon.py', (_q, r) => void r.setHeader('content-type', 'text/x-python').end(readFileSync(addon))),
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'framemesh_addon.py', source: readFileSync(addon) });
        },
      },
    ],
    server: { proxy: { '/api': target, '/ws': { target, ws: true } } },
  };
});
