import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        capture: resolve(__dirname, 'capture/index.html'),
        calibrate: resolve(__dirname, 'calibrate/index.html'),
        overlay: resolve(__dirname, 'overlay/index.html'),
        harness: resolve(__dirname, 'harness/index.html'),
      },
    },
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
