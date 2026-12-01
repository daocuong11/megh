import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// The frontend is built to public/build. Megh serves it as static files and
// reads build/.vite/manifest.json for the asset URLs and the Inertia version.
export default defineConfig({
  plugins: [vue()],
  base: '/build/',
  build: {
    outDir: 'public/build',
    emptyOutDir: true,
    manifest: true,
    rollupOptions: { input: 'client/app.ts' },
  },
});
