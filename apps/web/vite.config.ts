import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';

const addon = new URL('../../addon/framemesh_addon.py', import.meta.url);

// .env lives at the repo root
export default defineConfig(({ mode }) => {
  const target = loadEnv(mode, '../..', '').COORDINATOR_URL || 'http://localhost:8080';
  return {
    plugins: [
      {
        name: 'framemesh-addon', // the add-on is served as static files without a copy in git
        configureServer: (s) => void s.middlewares.use('/framemesh_addon.py', (_q, r) => void r.setHeader('content-type', 'text/x-python').end(readFileSync(addon))),
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'framemesh_addon.py', source: readFileSync(addon) });
        },
      },
    ],
    server: { proxy: { '/api': target, '/ws': { target, ws: true } } },
  };
});
