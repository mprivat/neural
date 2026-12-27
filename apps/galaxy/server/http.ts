import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { createVaultApi, type VaultConfig } from '@neural/vault-graph';

export interface AppServerOptions extends VaultConfig {
  /** Folder holding the built app (index.html and assets/). */
  dist: string;
  /** Host names to answer to, beyond this machine's own name, localhost, *.local and IP addresses. */
  allowedHosts?: string[];
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

/**
 * Whether a request's Host header names this machine. The server only answers
 * those, so a page on some other domain cannot be pointed at a LAN address to
 * read the vault through a visitor's browser.
 */
export function isAllowedHost(header: string | undefined, extra: readonly string[] = []): boolean {
  if (!header) return false;
  const name = header
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '');
  return (
    name === 'localhost' ||
    name === hostname().toLowerCase() ||
    name.endsWith('.local') ||
    name.endsWith('.localhost') ||
    isIP(name) !== 0 ||
    extra.includes(name)
  );
}

/** The built app plus the vault API on one HTTP server, with no dev tooling. */
export function createAppServer({ dist, allowedHosts = [], ...config }: AppServerOptions): Server {
  const extra = allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
  const api = createVaultApi(config);

  const serveStatic = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    let file = normalize(join(dist, pathname));
    const inside = file === dist || file.startsWith(dist + sep);
    const isFile = inside && existsSync(file) && statSync(file).isFile();
    if (!isFile) {
      // A missing asset is a real 404; any other path gets the app shell.
      if (!inside || extname(pathname)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      file = join(dist, 'index.html');
    }
    const hashed = file.startsWith(join(dist, 'assets') + sep);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': statSync(file).size,
      'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file).pipe(res);
  };

  const server = createServer((req, res) => {
    if (!isAllowedHost(req.headers.host, extra)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Host not allowed');
      return;
    }
    api.handle(req, res, () => serveStatic(req, res));
  });
  server.on('close', () => api.close());
  return server;
}
