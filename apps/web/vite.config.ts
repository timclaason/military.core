import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

const target = process.env.API_URL ?? 'http://127.0.0.1:3000';
export default defineConfig({
  plugins: [react()],
  // Build from the packages' sources, so the app needs no package build first.
  resolve: { conditions: ['@military/source', ...defaultClientConditions] },
  server: { host: '127.0.0.1', port: 5173, proxy: { '/api': { target, ws: true }, '/dev': target, '/auth': target } },
});
