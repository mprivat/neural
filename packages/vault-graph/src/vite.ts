import { watch, type FSWatcher } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { buildVaultIndex, type VaultIndex } from './build.ts';

type Next = (error?: unknown) => void;

/**
 * Serves the vault as a graph (`/api/graph`), raw notes (`/api/note?path=`) and
 * full-text search (`/api/search?q=`). The vault is only ever read.
 */
export function vaultGraphPlugin(vaultPath: string): Plugin {
  let cached: Promise<VaultIndex> | null = null;
  const index = () => (cached ??= buildVaultIndex(vaultPath));

  const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json') => {
    res.statusCode = status;
    res.setHeader('Content-Type', `${type}; charset=utf-8`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

  const handle = async (req: IncomingMessage, res: ServerResponse, next: Next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return next();
    try {
      const vault = await index();
      if (url.pathname === '/api/graph') return send(res, 200, vault.graph);
      if (url.pathname === '/api/note') {
        const text = vault.read(url.searchParams.get('path') ?? '');
        return text === undefined ? send(res, 404, { error: 'Unknown note' }) : send(res, 200, text, 'text/markdown');
      }
      if (url.pathname === '/api/search') return send(res, 200, vault.search(url.searchParams.get('q') ?? ''));
      return send(res, 404, { error: 'Unknown endpoint' });
    } catch (error) {
      cached = null;
      return send(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  };

  let watcher: FSWatcher | null = null;

  return {
    name: 'neural-vault-graph',
    configureServer(server) {
      server.middlewares.use(handle);
      let timer: NodeJS.Timeout | null = null;
      try {
        watcher = watch(vaultPath, { recursive: true }, (_event, file) => {
          if (!file || !/\.md$/i.test(file) || file.split(/[\\/]/).some((part) => part.startsWith('.'))) return;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            cached = null;
            server.ws.send({ type: 'custom', event: 'vault:changed' });
          }, 400);
        });
      } catch (error) {
        server.config.logger.warn(`neural: not watching the vault (${error instanceof Error ? error.message : error})`);
      }
      server.httpServer?.once('close', () => watcher?.close());
    },
    configurePreviewServer(server) {
      server.middlewares.use(handle);
    },
  };
}
