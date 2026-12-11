import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

function expandHome(p: string): string {
  if (p === '~') return homedir();
  return p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}

/**
 * Where the vault lives: NEURAL_VAULT wins, then neural.config.json at the repo root.
 */
export function resolveVaultPath(repoRoot: string): string {
  const fromEnv = process.env.NEURAL_VAULT;
  if (fromEnv) return resolve(expandHome(fromEnv));
  const configFile = join(repoRoot, 'neural.config.json');
  let config: { vaultPath?: unknown };
  try {
    config = JSON.parse(readFileSync(configFile, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${configFile}. Set NEURAL_VAULT or create the file.`, { cause: error });
  }
  if (typeof config.vaultPath !== 'string' || !config.vaultPath) {
    throw new Error(`${configFile} needs a "vaultPath" string.`);
  }
  const expanded = expandHome(config.vaultPath);
  return isAbsolute(expanded) ? expanded : resolve(repoRoot, expanded);
}
