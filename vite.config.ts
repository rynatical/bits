import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const backendProxy = {
  target: 'http://127.0.0.1:3000',
  changeOrigin: false,
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': backendProxy,
      '/media': backendProxy,
      '/healthz': backendProxy,
      '/sw.js': backendProxy,
      '/manifest.webmanifest': backendProxy,
    },
  },
});
