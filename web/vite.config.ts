import { defineConfig } from 'vite';

const api = 'http://localhost:3000';

export default defineConfig({
  root: import.meta.dirname,
  build: { outDir: '../dist/web', emptyOutDir: true },
  // During development Vite serves the pages and passes API calls to the backend.
  server: { proxy: { '/api': api, '/docs': api, '/health': api } },
});
