import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { resolveVaultPath } from '@neural/vault-graph';
import { vaultGraphPlugin } from '@neural/vault-graph/vite';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  plugins: [vaultGraphPlugin(resolveVaultPath(repoRoot))],
  server: { port: 4747, host: '127.0.0.1' },
  preview: { port: 4747, host: '127.0.0.1' },
  build: { target: 'es2023', chunkSizeWarningLimit: 1200 },
});
