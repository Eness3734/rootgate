import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../src/config.js';

/** Recursively lists .ts/.js files, skipping node_modules. */
function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(ts|js|mjs)$/.test(name) ? [p] : [];
  });
}

// The owner's wallet signs approvals. Only owner tools in firewall/scripts may
// touch it; the firewall server and any agent code must not.
const FORBIDDEN = [/OWNER_KEYPAIR_PATH/, /id\.json/, /ownerKeypairPath/, /scripts\/common/, /sign-approval/];

describe('owner wallet isolation', () => {
  const guarded = [...sourceFiles(join(REPO_ROOT, 'firewall/src')), ...sourceFiles(join(REPO_ROOT, 'agent'))];

  it('firewall server and agent code never reference the owner wallet', () => {
    expect(guarded.length).toBeGreaterThan(0);
    const offenders = guarded.filter((f) => FORBIDDEN.some((re) => re.test(readFileSync(f, 'utf8'))));
    expect(offenders).toEqual([]);
  });
});

// The agent knows only AGENT_KEYPAIR_PATH: no firewall key, no other key files,
// and no imports of firewall code or owner tools.
const AGENT_FORBIDDEN = [
  ...FORBIDDEN,
  /FIREWALL_KEYPAIR_PATH/,
  /(firewall|attacker|test-merchant|rpc-merchant|vault)-keypair/,
  /firewall\/(src|scripts)/,
  /sign-instruction|scripts\/user/,
  /loadEnvFile/,
];

describe('agent key isolation', () => {
  const agentFiles = sourceFiles(join(REPO_ROOT, 'agent'));

  it('agent code references only its own key', () => {
    expect(agentFiles.length).toBeGreaterThan(0);
    const offenders = agentFiles.flatMap((f) => {
      const text = readFileSync(f, 'utf8');
      return AGENT_FORBIDDEN.filter((re) => re.test(text)).map((re) => `${f}: ${re}`);
    });
    expect(offenders).toEqual([]);
  });

  it('the only key file name the agent mentions is agent-keypair.json', () => {
    const names = agentFiles.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/[\w-]+-keypair\.json/g)].map((m) => m[0]));
    expect(new Set(names)).toEqual(new Set(['agent-keypair.json']));
  });
});

