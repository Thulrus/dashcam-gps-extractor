/// <reference types="vitest/config" />
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';

/**
 * Content Security Policy for the production build. The page may only talk to
 * itself and the map tile server, so videos and tracks cannot be sent anywhere,
 * even by a bug or a compromised dependency. (Dev server is exempt: it needs
 * inline scripts and a websocket for hot reload.)
 */
const TILES = 'https://tiles.openfreemap.org';
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "worker-src 'self' blob:",
  `connect-src 'self' ${TILES}`,
  `img-src 'self' data: blob: ${TILES}`,
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function csp(): Plugin {
  return {
    name: 'csp',
    apply: 'build',
    transformIndexHtml: (html) =>
      html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
  };
}

// Relative base so the build works at https://<user>.github.io/<repo>/
export default defineConfig({
  base: './',
  plugins: [svelte(), csp()],
  worker: { format: 'es' },
  test: { include: ['test/**/*.test.ts'] },
});
