import { bindings, defineConfig } from 'cf/config';

// Read by the Vite plugin and by cf, both of which look for it, and for the
// build in .cloudflare/, in Vite's root. So cf runs from web/ (package.json).
export default defineConfig({
  worker: {
    name: 'equation',
    entrypoint: '../worker/index.ts',
    compatibilityDate: '2026-06-01',
    assets: {
      // A path with no file gets 404.html and a 404, never the app: the app is
      // served only at / and, by the Worker, at /g/*. A missing hashed bundle
      // 404s too, instead of answering a script request with HTML.
      notFoundHandling: '404-page',
      // EVERY path worker/index.ts handles has to be listed here. Anything not
      // listed is served by the asset server alone, so a missing entry 404s.
      // lib/deploy-config.test.ts keeps this list in sync with the handler.
      //
      // /.well-known is deliberately absent: everything there is a static file
      // (worker/catalog.ts), and scanners probe it constantly, so a miss is a
      // free asset-server 404 rather than a Worker invocation. /llms.txt and
      // /robots.txt are absent too: _headers gives them their UTF-8 charset.
      runWorkerFirst: ['/api', '/api/*', '/mcp', '/mcp/server-card', '/g/*'],
    },
    observability: { enabled: true },
    env: {
      ASSETS: bindings.assets(),
      // MCP tool usage (worker/mcp-usage.ts): tool, client, graph types and row
      // counts, never equation text. Read with scripts/traffic.ts; Analytics
      // Engine keeps three months.
      MCP_USAGE: bindings.analyticsEngineDataset({ name: 'equation_mcp' }),
    },
  },
});
