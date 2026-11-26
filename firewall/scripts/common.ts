import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { REPO_ROOT } from '../src/config.js';

export function loadEnv(): void {
  const envFile = resolve(REPO_ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

export function ownerKeypairPath(): string {
  const p = process.env.OWNER_KEYPAIR_PATH || '~/.config/solana/id.json';
  return p.startsWith('~/') ? resolve(homedir(), p.slice(2)) : resolve(REPO_ROOT, p);
}

export const explorer = (kind: 'address' | 'tx', id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
