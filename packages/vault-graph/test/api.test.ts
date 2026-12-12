import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createVaultApi, type VaultApi, type VaultGraph } from '../src/index.ts';

let root: string;
let api: VaultApi;
let server: Server;
let base: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'neural-api-'));
  await mkdir(join(root, 'wiki'));
  await writeFile(join(root, 'wiki/alpha.md'), '# Alpha\n\nLinks to [[Beta]] about lighthouses.\n');
  await writeFile(join(root, 'wiki/beta.md'), '# Beta\n\n## Part\nBody\n');
  api = createVaultApi(root, () => {});
  server = createServer((req, res) => api.handle(req, res, () => res.writeHead(404).end('fallthrough')));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  api.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
});

describe('createVaultApi', () => {
  it('serves the graph', async () => {
    const graph = (await (await fetch(`${base}/api/graph`)).json()) as VaultGraph;
    expect(graph.meta.notes).toBe(2);
    expect(graph.links.some((l) => l.kind === 'link')).toBe(true);
  });

  it('serves indexed notes only', async () => {
    const note = await fetch(`${base}/api/note?path=${encodeURIComponent('wiki/beta.md')}`);
    expect(note.headers.get('content-type')).toMatch(/text\/markdown/);
    expect(await note.text()).toMatch(/^# Beta/);
    expect((await fetch(`${base}/api/note?path=${encodeURIComponent('wiki/missing.md')}`)).status).toBe(404);
  });

  it('searches note bodies', async () => {
    const hits = (await (await fetch(`${base}/api/search?q=lighthouse`)).json()) as { id: string }[];
    expect(hits.map((h) => h.id)).toEqual(['n:wiki/alpha']);
  });

  it('passes non-API paths on and rejects unknown endpoints', async () => {
    expect(await (await fetch(`${base}/index.html`)).text()).toBe('fallthrough');
    expect((await fetch(`${base}/api/nope`)).status).toBe(404);
  });

  it('greets event subscribers and announces vault edits', async () => {
    const controller = new AbortController();
    const res = await fetch(`${base}/api/events`, { signal: controller.signal });
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let seen = '';
    const until = async (text: string) => {
      while (!seen.includes(text)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream ended before "${text}"`);
        seen += value;
      }
    };
    await until('event: hello');
    await writeFile(join(root, 'wiki/gamma.md'), '# Gamma\n');
    await until('event: changed');
    controller.abort();
    const graph = (await (await fetch(`${base}/api/graph`)).json()) as VaultGraph;
    expect(graph.meta.notes).toBe(3);
  });
});
