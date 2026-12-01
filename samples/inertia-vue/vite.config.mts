import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// Builds frontend/ into public/build. app.useVite() serves it at /build/ and
// @vite('frontend/app.ts') in views/app.megh.html prints its tags.
export default defineConfig({
  plugins: [vue()],
  base: '/build/',
  // public/ is served by Megh; Vite only writes into public/build.
  publicDir: false,
  build: {
    outDir: 'public/build',
    emptyOutDir: true,
    manifest: true,
    rollupOptions: { input: ['frontend/app.ts'] },
  },
});
