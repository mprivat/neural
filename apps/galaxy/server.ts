/**
 * Production entry point. Run `npm run build` first, then `npm start`.
 *
 *   HOST                  interface to bind (default 127.0.0.1; 0.0.0.0 to serve the network)
 *   PORT                  port (default 4747)
 *   NEURAL_VAULT          vault path, overriding neural.config.json
 *   NEURAL_ALLOWED_HOSTS  extra comma-separated host names the server answers to
 */
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveVaultConfig } from '@neural/vault-graph';
import { createAppServer } from './server/http.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = join(here, 'dist');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4747);

if (!existsSync(join(dist, 'index.html'))) {
  console.error(`neural: no build found in ${dist}. Run "npm run build" first.`);
  process.exit(1);
}
const config = resolveVaultConfig(join(here, '..', '..'));
const { vaultPath } = config;
if (!existsSync(vaultPath)) {
  console.error(`neural: vault not found at ${vaultPath}. Check neural.config.json or NEURAL_VAULT.`);
  process.exit(1);
}

const server = createAppServer({
  dist,
  ...config,
  allowedHosts: (process.env.NEURAL_ALLOWED_HOSTS ?? '').split(','),
});
server.on('error', (error) => {
  console.error(`neural: ${error.message}`);
  process.exit(1);
});
server.listen(port, host, () => {
  console.log(`neural: serving ${vaultPath}`);
  console.log(`neural: listening on http://${host === '0.0.0.0' ? hostname() : host}:${port}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
