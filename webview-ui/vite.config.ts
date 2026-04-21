import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Vite config for the Block Viewer webview UI.
 *
 * Builds a single JS + CSS bundle that the Extension Host
 * loads into the Webview Panel via a <script> tag.
 */
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Predictable filenames so BlockViewerPanel.ts can reference them
        entryFileNames: 'assets/index.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name].[ext]',
      },
    },
  },
  // Do not inject BASE_URL — Webview uses vscode-resource: protocol
  base: '',
});
