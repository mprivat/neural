import type { Plugin } from 'vite';
import { createVaultApi, type VaultApi } from './api.ts';

/** Mounts the vault API on Vite's dev server. Production uses apps/galaxy/server.ts. */
export function vaultGraphPlugin(vaultPath: string): Plugin {
  let api: VaultApi | null = null;
  return {
    name: 'neural-vault-graph',
    configureServer(server) {
      api = createVaultApi(vaultPath, (message) => server.config.logger.warn(message));
      server.middlewares.use(api.handle);
      server.httpServer?.once('close', () => api?.close());
    },
  };
}
