import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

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
