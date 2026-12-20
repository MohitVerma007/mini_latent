import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import react from '@vitejs/plugin-react';
import type { Connect, ViteDevServer } from 'vite';
import { defineConfig, loadEnv } from 'vite';

const DEFAULT_UPSTREAM = 'http://localhost:3000';

function upstreamFrom(req: IncomingMessage, fallback: string): URL | null {
  const header = req.headers['x-minilatent-target'];
  const raw = (Array.isArray(header) ? header[0] : header) || fallback;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

function proxyApi(fallback: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    const original = req.url ?? '/';
    if (original !== '/api' && !original.startsWith('/api/') && !original.startsWith('/api?')) {
      next();
      return;
    }
    const target = upstreamFrom(req, fallback);
    if (!target) {
      res.statusCode = 400;
      res.end('Upstream URL must be an absolute http(s) URL');
      return;
    }
    const path = original.replace(/^\/api/, '') || '/';
    const lib = target.protocol === 'https:' ? https : http;
    const headers: Record<string, string | string[] | undefined> = {
      ...req.headers,
      host: target.host,
    };
    delete headers['x-minilatent-target'];
    const proxyReq = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        method: req.method,
        path,
        headers,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );
    proxyReq.on('error', () => {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader('content-type', 'text/plain; charset=utf-8');
        res.end('Upstream unreachable');
      } else {
        res.end();
      }
    });
    req.on('aborted', () => proxyReq.destroy());
    req.pipe(proxyReq);
  };
}

function attach(server: ViteDevServer, fallback: string): void {
  server.middlewares.use(proxyApi(fallback));
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const fallback = env.VITE_SERVER_URL || DEFAULT_UPSTREAM;
  return {
    plugins: [
      react(),
      {
        name: 'minilatent-upstream-proxy',
        configureServer(server) {
          attach(server, fallback);
        },
        configurePreviewServer(server) {
          attach(server as unknown as ViteDevServer, fallback);
        },
      },
    ],
    preview: {
    allowedHosts: true,
    },
    server: { port: 5173 },
  };
});

export type { ServerResponse };
