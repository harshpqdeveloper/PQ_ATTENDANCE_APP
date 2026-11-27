import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * Local development only: serves the Vercel serverless functions in /api
 * from the Vite dev server, so `npm run dev` runs the full stack without the
 * Vercel CLI. In production Vercel runs /api natively.
 */
function localVercelApi() {
  const notFound = (res) => {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Not found' }));
  };

  return {
    name: 'pq-local-vercel-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (!url.pathname.startsWith('/api/')) return next();

        // Only plain route segments; files/folders starting with "_" are private helpers.
        const route = url.pathname.slice('/api/'.length).replace(/\/+$/, '');
        if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(route)) return notFound(res);

        const file = resolve(root, 'api', `${route}.js`);
        if (!existsSync(file)) return notFound(res);

        try {
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 64 * 1024) {
              res.statusCode = 413;
              res.setHeader('Content-Type', 'application/json');
              return res.end(JSON.stringify({ error: 'Request body too large' }));
            }
            chunks.push(chunk);
          }
          const raw = Buffer.concat(chunks).toString('utf8');
          req.body = raw.length ? raw : undefined;

          const mod = await import(`${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`);
          await mod.default(req, res);
        } catch (err) {
          console.error('[api]', err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'Internal server error' }));
          }
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // Make .env values available to the local /api handlers (server side only).
  // Only VITE_* variables are ever exposed to the browser bundle.
  //
  // Vite restarts in the same Node process when a .env file changes, and it
  // gives existing process.env values priority over the files. So first remove
  // the values *we* injected last time, otherwise stale values would win.
  // Variables set by the real environment (CI, shell) are never touched.
  const injected = (globalThis.__pqInjectedEnvKeys ??= new Set());
  for (const key of injected) delete process.env[key];
  injected.clear();
  const env = loadEnv(mode, root, '');
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
      injected.add(key);
    }
  }

  return {
    plugins: [react(), tailwindcss(), localVercelApi()],
    server: { port: 5173 },
    build: {
      sourcemap: false,
      chunkSizeWarningLimit: 1200,
    },
  };
});
