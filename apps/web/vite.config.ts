import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// apps/web Vite config (foundation §3): React plugin, dev proxy /api -> apps/api on
// localhost:3000 (so the browser Origin stays http://localhost:5173, matching APP_ORIGIN for
// the CSRF Origin check, §6.3), and pdf.js worker asset handled via `?url` imports (built-in
// Vite asset handling — no extra plugin needed).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
