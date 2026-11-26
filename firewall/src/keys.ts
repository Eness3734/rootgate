import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createKeyPairSignerFromBytes, type KeyPairSigner } from '@solana/kit';

/** Loads a solana-keygen JSON keypair file (64 numbers). The secret never leaves this process. */
export async function loadKeypairSigner(path: string): Promise<KeyPairSigner> {
  const bytes: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(bytes) || bytes.length !== 64) {
    throw new Error(`${path} is not a 64-byte solana-keygen keypair file`);
  }
  return createKeyPairSignerFromBytes(Uint8Array.from(bytes as number[]));
}

/**
 * Creates a new keypair file in solana-keygen format (mode 0600) if none exists.
 * Returns whether a file was created. Never prints key material.
 */
export function createKeypairFileIfMissing(path: string): boolean {
  if (existsSync(path)) return false;
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  writeFileSync(path, JSON.stringify([...seed, ...pub]), { mode: 0o600, flag: 'wx' });
  return true;
}
