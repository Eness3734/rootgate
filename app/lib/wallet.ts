import { getBase58Decoder, isAddress, type Address } from '@solana/kit';

export interface WalletPublicKeyLike {
  toBase58?: () => string;
  toString: () => string;
}

export interface BrowserWalletProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: WalletPublicKeyLike | null;
  connect: () => Promise<{ publicKey?: WalletPublicKeyLike } | void>;
  disconnect?: () => Promise<void>;
  signMessage: (
    message: Uint8Array,
    display?: 'utf8',
  ) => Promise<Uint8Array | { signature: Uint8Array }>;
}

interface WindowWithSolana {
  phantom?: { solana?: BrowserWalletProvider };
  solflare?: BrowserWalletProvider;
  solana?: BrowserWalletProvider;
}

/** Finds an injected Solana wallet provider in the browser, if present. */
export function detectBrowserWallet(win?: unknown): BrowserWalletProvider | null {
  const w = (win ?? (typeof window !== 'undefined' ? window : undefined)) as WindowWithSolana | undefined;
  if (!w) return null;
  if (w.phantom?.solana?.signMessage) return w.phantom.solana;
  if (w.solana?.signMessage) return w.solana;
  if (w.solflare?.signMessage) return w.solflare;
  return null;
}

function readPubkey(pk: WalletPublicKeyLike | null | undefined): Address {
  const raw = pk?.toBase58 ? pk.toBase58() : pk?.toString();
  if (!raw || !isAddress(raw)) {
    throw new Error('Could not get a valid Solana address from the wallet.');
  }
  return raw;
}

/** Connects to the browser wallet and returns its validated Solana address. */
export async function connectBrowserWallet(provider?: BrowserWalletProvider | null): Promise<Address> {
  const p = provider ?? detectBrowserWallet();
  if (!p) {
    throw new Error('No Solana wallet (Phantom / Solflare) found in the browser.');
  }
  const res = await p.connect();
  const pk = (res && typeof res === 'object' && 'publicKey' in res ? res.publicKey : undefined) ?? p.publicKey;
  return readPubkey(pk);
}

/** Normalizes wallet `signMessage` output into a 64-byte Ed25519 signature buffer. */
export function extractSignatureBytes(result: Uint8Array | { signature: Uint8Array }): Uint8Array {
  const bytes = result instanceof Uint8Array ? result : result?.signature;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 64) {
    throw new Error('The wallet did not return a valid 64-byte Ed25519 signature.');
  }
  return bytes;
}

/**
 * Asks the wallet to sign a UTF-8 text message (`RootGate approve ...` or
 * `RootGate instruction ...`) and returns the base58-encoded Ed25519 signature
 * expected by the firewall server.
 */
export async function signUtf8WithProvider(provider: BrowserWalletProvider, text: string): Promise<string> {
  const messageBytes = new TextEncoder().encode(text);
  const raw = await provider.signMessage(messageBytes, 'utf8');
  const sigBytes = extractSignatureBytes(raw);
  return getBase58Decoder().decode(sigBytes);
}
