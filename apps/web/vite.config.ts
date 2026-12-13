import { defineConfig } from 'vite';

const target = process.env.COORDINATOR_URL ?? 'http://localhost:8080';

export default defineConfig({
  server: { proxy: { '/api': target, '/ws': { target, ws: true } } },
});
