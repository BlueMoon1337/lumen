import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Relative asset paths, so the build loads from any folder (and inside the desktop app).
  base: './',
  server: { port: 5173, strictPort: true },
  // The HEIC decoder loads only when a HEIC photo is added; bundle it up front in development so
  // its first use doesn't reload the page.
  optimizeDeps: { include: ['heic-to'] },
  build: {
    // The oldest web view Lumen runs in is macOS 12.3's (Safari 15.4). Vite's own choice is newer, and wrote the
    // small-window rules in styles.css in a way only macOS 13.3 and later read.
    target: ['safari15.4', 'chrome111', 'edge111', 'firefox114'],
    // Each in a file of its own, loaded when it's needed: the HEIC decoder (libheif), about 3 MB, and
    // the two Bibles that come with Lumen, about 4 each.
    chunkSizeWarningLimit: 4200,
  },
});
