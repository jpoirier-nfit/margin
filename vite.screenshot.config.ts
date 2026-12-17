import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Builds the real UI against a fake backend (src/screenshot) so the README image never shows real files.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist-screenshot', emptyOutDir: true, rollupOptions: { input: 'screenshot.html' } },
})
