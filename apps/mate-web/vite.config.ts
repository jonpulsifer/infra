import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `bun run dev` serves dev/mock.ts here; set MATE_WEB_DEV_API to use a real
// mate (its web and talk ports behind one origin) instead.
const api = process.env.MATE_WEB_DEV_API ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [react()],
  build: { sourcemap: false, assetsDir: 'assets' },
  server: {
    proxy: {
      '/api': api,
      '/talk': { target: api.replace(/^http/, 'ws'), ws: true },
    },
  },
});
