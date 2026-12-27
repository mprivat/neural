import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, existsSync, watch, type FSWatcher } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { buildVaultIndex, type Unreadable, type VaultIndex } from './build.ts';
import type { VaultConfig } from './config.ts';
import { markdownLink } from './links.ts';

export interface VaultApi {
  /** Handle the vault API and direct Markdown links. Pass other paths to the app. */
  handle(req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void): void;
  close(): void;
}

/**
 * The vault over HTTP: the graph (`/api/graph`), raw notes (`/api/note?path=`),
 * full-text search (`/api/search?q=`) and a server-sent event stream (`/api/events`)
 * that announces edits. The vault is only ever read.
 */
const BRCTL = '/usr/bin/brctl';
const FIRST_RECHECK_MS = 15_000;
const MAX_RECHECK_MS = 5 * 60_000;

/**
 * Ask iCloud Drive to download items it is holding back. A background service gets
 * EDEADLK instead of an automatic download when it touches one, so it has to ask.
 * This changes nothing in the vault; it only brings the local copy up to date.
 */
function requestDownloads(vaultPath: string, items: Unreadable[]) {
  if (process.platform !== 'darwin' || !existsSync(BRCTL)) return;
  for (const item of items.filter((u) => u.reason === 'EDEADLK').slice(0, 200)) {
    execFile(BRCTL, ['download', join(vaultPath, item.path)], { timeout: 30_000 }, () => {
      /* Best effort: the next recheck shows whether it worked. */
    });
  }
}

/** Only paths parsed from published links are candidates. Reject symlinks anywhere in the archive path. */
async function readSource(vault: VaultIndex, path: string): Promise<string | undefined> {
  if (!vault.sources.has(path)) return;
  try {
    const archive = join(dirname(await realpath(vault.root)), 'sources');
    const file = join(archive, path);
    if ((await realpath(file)) !== file) return;
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if ((await handle.stat()).isFile()) return await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    // An unavailable original must not disclose filesystem details or invalidate the wiki.
    return;
  }
}

export function createVaultApi(config: VaultConfig | string, warn: (message: string) => void = console.warn): VaultApi {
  const { vaultPath, linkedSources = false } = typeof config === 'string' ? { vaultPath: config } : config;
  // Changes whenever this process restarts, so open pages can tell they are talking to a new build.
  const bootId = randomUUID();
  let cached: Promise<VaultIndex> | null = null;
  let closed = false;

  const listeners = new Set<ServerResponse>();
  const emit = (event: string, data: string) => {
    for (const res of listeners) res.write(`event: ${event}\ndata: ${data}\n\n`);
  };

  // Unreadable items: report each distinct set once, ask for them to be downloaded, and
  // look again on a growing interval until they can be read, then tell open pages.
  let reported = '';
  let recheck: NodeJS.Timeout | null = null;
  let recheckDelay = FIRST_RECHECK_MS;
  const signature = (vault: VaultIndex) => vault.unreadable.map((u) => u.path).join('\n');

  const review = (vault: VaultIndex) => {
    const key = signature(vault);
    if (key !== reported) {
      if (key) {
        const list = vault.unreadable.map((u) => `${u.path} (${u.kind}, ${u.reason})`).join(', ');
        warn(`neural: left out ${vault.unreadable.length} unreadable item(s): ${list}`);
      } else {
        warn('neural: everything in the vault is readable again');
      }
      reported = key;
      recheckDelay = FIRST_RECHECK_MS;
    }
    if (!key || closed) return;
    requestDownloads(vaultPath, vault.unreadable);
    if (recheck) clearTimeout(recheck);
    recheck = setTimeout(() => {
      recheck = null;
      buildVaultIndex(vaultPath).then(
        (fresh) => {
          if (closed) return;
          if (signature(fresh) === reported) {
            recheckDelay = Math.min(recheckDelay * 2, MAX_RECHECK_MS);
            review(fresh);
            return;
          }
          cached = Promise.resolve(fresh);
          review(fresh);
          emit('changed', '{}');
        },
        (error: unknown) => warn(`neural: recheck failed (${error instanceof Error ? error.message : error})`),
      );
    }, recheckDelay);
    recheck.unref();
  };

  const index = () =>
    (cached ??= buildVaultIndex(vaultPath).then((vault) => {
      review(vault);
      return vault;
    }));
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

  const serveSource = async (res: ServerResponse, vault: VaultIndex, path: string) => {
    const text = await readSource(vault, path);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return text === undefined ? send(res, 404, { error: 'Source unavailable' }) : send(res, 200, text, 'text/plain');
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
      // Old bookmarks and links from other apps should land in the same reader.
      if (!url.pathname.startsWith('/api/')) {
        const link = markdownLink('', url.pathname);
        const id = link && vault.noteId(link.path);
        // Legacy original URLs use /sources/. Published wiki pages take precedence.
        if (!id && linkedSources && link?.path.startsWith('sources/')) {
          return serveSource(res, vault, link.path.slice('sources/'.length));
        }
        if (!id) return send(res, 404, 'Unknown note', 'text/plain');
        res.writeHead(302, { Location: '/#' + encodeURIComponent(id), 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (url.pathname === '/api/graph') {
        return send(res, 200, linkedSources ? { ...vault.graph, linkedSources } : vault.graph);
      }
      if (url.pathname === '/api/source' && linkedSources && (req.method === 'GET' || req.method === 'HEAD')) {
        return serveSource(res, vault, url.searchParams.get('path') ?? '');
      }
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
      const direct = (req.method === 'GET' || req.method === 'HEAD') && /\.md$/i.test(url.pathname);
      if (!direct && !url.pathname.startsWith('/api/')) return next();
      void respond(url, req, res);
    },
    close() {
      closed = true;
      if (recheck) clearTimeout(recheck);
      clearInterval(heartbeat);
      if (timer) clearTimeout(timer);
      watcher?.close();
      for (const res of listeners) res.end();
      listeners.clear();
    },
  };
}
