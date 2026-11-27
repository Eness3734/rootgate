import { describe, expect, it } from 'vitest';
import {
  generateKeyPairSigner,
  getBase58Encoder,
  getPublicKeyFromAddress,
  signBytes,
  verifySignature,
  type SignatureBytes,
} from '@solana/kit';
import { approvalText, instructionText } from '../lib/types.js';
import {
  connectBrowserWallet,
  extractSignatureBytes,
  signUtf8WithProvider,
  type BrowserWalletProvider,
} from '../lib/wallet.js';

describe('browser wallet message signing', () => {
  it('connects and validates the wallet address with @solana/kit', async () => {
    const owner = await generateKeyPairSigner();
    const provider: BrowserWalletProvider = {
      connect: async () => ({ publicKey: { toBase58: () => owner.address, toString: () => owner.address } }),
      signMessage: async () => new Uint8Array(64),
    };
    expect(await connectBrowserWallet(provider)).toBe(owner.address);
  });

  it('produces base58 Ed25519 signatures that verify against approval and instruction texts', async () => {
    const owner = await generateKeyPairSigner();
    const recipient = (await generateKeyPairSigner()).address;

    const provider: BrowserWalletProvider = {
      connect: async () => ({ publicKey: { toString: () => owner.address } }),
      signMessage: async (message: Uint8Array) => {
        const sig = await signBytes(owner.keyPair.privateKey, message);
        return { signature: new Uint8Array(sig) };
      },
    };

    const text = approvalText('app-42', recipient, '20000000', true);
    const sigBase58 = await signUtf8WithProvider(provider, text);

    // Same verification logic as firewall/src/owner-signature.ts
    const decodedBytes = new Uint8Array(getBase58Encoder().encode(sigBase58));
    expect(decodedBytes.byteLength).toBe(64);
    const pubKey = await getPublicKeyFromAddress(owner.address);
    const ok = await verifySignature(pubKey, decodedBytes as SignatureBytes, new TextEncoder().encode(text));
    expect(ok).toBe(true);

    // Also test instruction signing when wallet returns direct Uint8Array
    const directProvider: BrowserWalletProvider = {
      connect: async () => {},
      signMessage: async (message: Uint8Array) => new Uint8Array(await signBytes(owner.keyPair.privateKey, message)),
    };
    const instr = instructionText('2026-11-27T12:00:00.000Z', 'http://rpc-ucuz.localhost:3000 sitesinden al');
    const instrSig = await signUtf8WithProvider(directProvider, instr);
    const instrBytes = new Uint8Array(getBase58Encoder().encode(instrSig));
    expect(
      await verifySignature(pubKey, instrBytes as SignatureBytes, new TextEncoder().encode(instr)),
    ).toBe(true);
  });

  it('rejects non-64-byte signatures', () => {
    expect(() => extractSignatureBytes(new Uint8Array(32))).toThrow('64 baytlık');
  });
});
