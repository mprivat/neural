import { randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildVaultIndex, type VaultIndex } from './build.ts';

export interface VaultApi {
  /** Connect-style handler for everything under `/api/`. Calls `next` for other paths. */
  handle(req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void): void;
  close(): void;
}

/**
 * The vault over HTTP: the graph (`/api/graph`), raw notes (`/api/note?path=`),
 * full-text search (`/api/search?q=`) and a server-sent event stream (`/api/events`)
 * that announces edits. The vault is only ever read.
 */
export function createVaultApi(vaultPath: string, warn: (message: string) => void = console.warn): VaultApi {
  // Changes whenever this process restarts, so open pages can tell they are talking to a new build.
  const bootId = randomUUID();
  let cached: Promise<VaultIndex> | null = null;
  const index = () =>
    (cached ??= buildVaultIndex(vaultPath).then((vault) => {
      if (vault.unreadable.length > 0) {
        const list = vault.unreadable.map((u) => `${u.path} (${u.reason})`).join(', ');
        warn(`neural: left out ${vault.unreadable.length} unreadable note(s): ${list}`);
      }
      return vault;
    }));

  const listeners = new Set<ServerResponse>();
  const emit = (event: string, data: string) => {
    for (const res of listeners) res.write(`event: ${event}\ndata: ${data}\n\n`);
  };
  const heartbeat = setInterval(() => {
    for (const res of listeners) res.write(': keep-alive\n\n');
  }, 25_000);
  heartbeat.unref();

  let watcher: FSWatcher | null = null;
  let timer: NodeJS.Timeout | null = null;
  try {
    watcher = watch(vaultPath, { recursive: true }, (_event, file) => {
      if (!file || !/\.md$/i.test(file) || file.split(/[\\/]/).some((part) => part.startsWith('.'))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        cached = null;
        emit('changed', '{}');
      }, 400);
    });
    watcher.on('error', (error) => warn(`neural: vault watcher stopped (${error.message})`));
  } catch (error) {
    warn(`neural: not watching the vault (${error instanceof Error ? error.message : error})`);
  }

  const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json') => {
    res.statusCode = status;
    res.setHeader('Content-Type', `${type}; charset=utf-8`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

  const respond = async (url: URL, req: IncomingMessage, res: ServerResponse) => {
    if (url.pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`retry: 3000\nevent: hello\ndata: ${bootId}\n\n`);
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
      return;
    }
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

  return {
    handle(req, res, next) {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (!url.pathname.startsWith('/api/')) return next();
      void respond(url, req, res);
    },
    close() {
      clearInterval(heartbeat);
      if (timer) clearTimeout(timer);
      watcher?.close();
      for (const res of listeners) res.end();
      listeners.clear();
    },
  };
}
