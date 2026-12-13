import { defineConfig, loadEnv } from 'vite';

// .env лежит в корне репо
export default defineConfig(({ mode }) => {
  const target = loadEnv(mode, '../..', '').COORDINATOR_URL || process.env.COORDINATOR_URL || 'http://localhost:8080';
  return { server: { proxy: { '/api': target, '/ws': { target, ws: true } } } };
});
