import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const APP_ROOT = fileURLToPath(new URL('../', import.meta.url));

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === '.next' || name === 'test') return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx|js|mjs)$/.test(name) ? [p] : [];
  });
}

// The web panel must never read any keypair file from disk; all owner signatures
// come from the user's wallet (or explicit base58 signature input).
const FORBIDDEN_PATTERNS = [
  /OWNER_KEYPAIR_PATH/,
  /FIREWALL_KEYPAIR_PATH/,
  /AGENT_KEYPAIR_PATH/,
  /[\w-]+-keypair\.json/,
  /id\.json/,
];

describe('panel key isolation', () => {
  it('never references or reads private keypair files', () => {
    const files = [...sourceFiles(join(APP_ROOT, 'app')), ...sourceFiles(join(APP_ROOT, 'lib'))];
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((f) => FORBIDDEN_PATTERNS.some((re) => re.test(readFileSync(f, 'utf8'))));
    expect(offenders).toEqual([]);
  });
});
