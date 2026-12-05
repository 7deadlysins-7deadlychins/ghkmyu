import { defineConfig } from 'vite';

// base: './' makes the built game work when served from any sub-path
// (DigitalOcean App Platform static sites, GitHub Pages, etc.)
export default defineConfig({
  base: './',
  build: {
    target: 'esnext',
    outDir: 'dist',
    sourcemap: false
  },
  server: {
    host: true,
    port: 5173
  }
});
