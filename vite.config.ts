import { defineConfig } from 'vite';

// Relative asset paths, so the build works from any folder of the web server.
export default defineConfig({
  base: './',
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 700 },
});
