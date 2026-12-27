import type { SearchHit, VaultGraph } from '@neural/vault-graph';

async function get(url: string, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`${url} failed (${res.status}) ${detail.slice(0, 200)}`);
  }
  return res;
}

export const fetchGraph = async (): Promise<VaultGraph> => (await get('/api/graph')).json();

export const fetchNote = async (path: string, signal?: AbortSignal): Promise<string> =>
  (await get(`/api/note?path=${encodeURIComponent(path)}`, signal)).text();

export const sourceUrl = (path: string) => `/api/source?path=${encodeURIComponent(path)}`;

export const fetchSource = async (path: string, signal: AbortSignal): Promise<string> =>
  (await get(sourceUrl(path), signal)).text();

export const searchVault = async (query: string, signal?: AbortSignal): Promise<SearchHit[]> =>
  (await get(`/api/search?q=${encodeURIComponent(query)}`, signal)).json();
