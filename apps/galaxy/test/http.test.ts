import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppServer, isAllowedHost } from '../server/http.ts';

let root: string;
let server: Server;
let port: number;

/** A raw request, so the path and Host header go out exactly as written. */
function get(path: string, host = 'localhost'): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { Host: host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'neural-http-'));
  await mkdir(join(root, 'dist/assets'), { recursive: true });
  await mkdir(join(root, 'vault'));
  await writeFile(join(root, 'dist/index.html'), '<!doctype html><title>shell</title>');
  await writeFile(join(root, 'dist/assets/app-abc123.js'), 'console.log(1)');
  await writeFile(join(root, 'secret.txt'), 'outside the build');
  await mkdir(join(root, 'sources'));
  await writeFile(join(root, 'sources/First draft.md'), '# Archive only\n[More](unlinked.md)');
  await writeFile(join(root, 'sources/unlinked.md'), 'Unpublished');
  await writeFile(join(root, 'outside.md'), 'Private');
  await symlink(join(root, 'outside.md'), join(root, 'sources/alias.md'));
  await symlink(root, join(root, 'sources/folder'));
  await writeFile(join(root, 'vault/one.md'), [
    '# One',
    '[Original](<../sources/First draft.md>)',
    '[Alias](../sources/alias.md)',
    '[Folder](../sources/folder/outside.md)',
    '[Elsewhere](../sources/../outside.md)',
    '`[Code](../sources/unlinked.md)`',
  ].join('\n'));
  server = createAppServer({
    dist: join(root, 'dist'), vaultPath: join(root, 'vault'), linkedSources: true, allowedHosts: ['brain.example'],
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
});

describe('isAllowedHost', () => {
  it('accepts this machine and the local network', () => {
    for (const host of ['localhost:4747', 'ground.local:4747', 'GROUND.local', '192.168.68.72:4747', '[::1]:4747']) {
      expect(isAllowedHost(host), host).toBe(true);
    }
    expect(isAllowedHost('brain.example', ['brain.example'])).toBe(true);
  });

  it('rejects other names and a missing header', () => {
    for (const host of ['example.com', 'ground.local.example.com', 'localhost.example.com:4747']) {
      expect(isAllowedHost(host), host).toBe(false);
    }
    expect(isAllowedHost(undefined)).toBe(false);
  });
});

describe('createAppServer', () => {
  it('serves the app shell and long-caches hashed assets', async () => {
    const shell = await get('/');
    expect(shell.status).toBe(200);
    expect(shell.headers['content-type']).toMatch(/text\/html/);
    expect(shell.headers['cache-control']).toBe('no-cache');
    const asset = await get('/assets/app-abc123.js');
    expect(asset.body).toBe('console.log(1)');
    expect(asset.headers['cache-control']).toMatch(/immutable/);
  });

  it('falls back to the shell for routes but not for missing files', async () => {
    expect((await get('/some/route')).body).toMatch(/shell/);
    expect((await get('/assets/missing.js')).status).toBe(404);
  });

  it('never serves files outside the build folder', async () => {
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/../../secret.txt']) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
      expect(res.body).not.toMatch(/outside the build/);
    }
  });

  it('serves the vault API', async () => {
    const res = await get('/api/graph');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).meta.notes).toBe(1);
  });

  it('serves only explicitly linked originals, outside graph and search', async () => {
    const source = await get('/api/source?path=First%20draft.md');
    expect(source.status).toBe(200);
    expect(source.headers['content-type']).toMatch(/^text\/plain/);
    expect(source.headers['cache-control']).toBe('no-store');
    expect(source.body).toContain('Archive only');
    expect((await get('/api/search?q=Archive%20only')).body).toBe('[]');
    expect((await get('/api/note?path=../sources/First%20draft.md')).status).toBe(404);
    expect((await get('/sources/First%20draft.md')).body).toBe(source.body);
    expect((await get('/sources/unlinked.md')).status).toBe(404);
    for (const path of ['unlinked.md', 'alias.md', 'folder/outside.md', '../outside.md', 'missing.md']) {
      const res = await get('/api/source?path=' + encodeURIComponent(path));
      expect(res.status, path).toBe(404);
      expect(res.body).not.toContain(root);
    }
  });

  it('refuses requests addressed to another host', async () => {
    expect((await get('/api/graph', 'example.com')).status).toBe(403);
    expect((await get('/', 'example.com')).status).toBe(403);
    expect((await get('/api/graph', 'brain.example')).status).toBe(200);
  });
});
