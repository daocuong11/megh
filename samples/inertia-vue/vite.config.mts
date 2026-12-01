import { defineConfig } from 'vite';
import { megh } from '@meghjs/core/vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [
    // Builds frontend/ into public/build for app.useVite() and @vite('frontend/app.ts').
    // Under `megh serve` it runs Vite's dev server with hot module replacement.
    megh({ input: ['frontend/app.ts'] }),
    vue(),
  ],
});
