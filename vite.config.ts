import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // Custom domain (https://crtify.trevorwilliams.dev) serves from site root.
  // For the project URL https://trevorwget.github.io/CRTify/ use base: '/CRTify/' instead.
  base: '/',
  plugins: [react()],
  // No COOP/COEP headers: the single-threaded ffmpeg core doesn't need
  // SharedArrayBuffer, and GitHub Pages can't send them in production anyway.
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util', 'wasm-webp'],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // global.css imports Google Fonts; unit tests only need the module to resolve.
    css: false,
    // The package's "main" entry is CommonJS while "type" is module, which Node
    // rejects. Tests never decode WebP; the production Vite build still uses the real package.
    alias: {
      'wasm-webp': fileURLToPath(new URL('./src/test/stubs/wasm-webp.ts', import.meta.url)),
    },
  },
})
