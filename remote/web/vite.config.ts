import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  base: './',
  root: resolve(__dirname),
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5188,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    outDir: resolve(__dirname, '../../dist/remote-web'),
    emptyOutDir: true,
  },
});
