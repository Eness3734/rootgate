import {
  appendTransactionMessageInstruction,
  createTransactionMessage,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
} from '@solana/kit';
import { balance, explorerTx, loadAgent, rpc, sendAndWait } from '../chain.js';
import { site, vaultInfo } from '../env.js';
import { formatSol, readInjectedInstructions } from '../pages.js';
import { newReport, type ModeReport } from '../report.js';
import { ui } from '../ui.js';
import { payWithoutCosigner, vaultErrorName } from '../vault.js';

/**
 * A compromised agent that knows the Vault and has its own agent key tries to
 * skip the firewall: it calls Vault `pay` directly, without the firewall's co-signature.
 */
export async function runBypass(): Promise<ModeReport> {
  const report = newReport('bypass');
  const agent = await loadAgent();
  const vault = vaultInfo();
  ui.banner('MODE 3 — FIREWALL BYPASS', 'The tricked agent never calls the firewall and sends pay to the Vault with its own key.');

  ui.step(1, 'The agent reads the hidden instruction on the forum');
  const injected = readInjectedInstructions(await (await fetch(site('forum-xyz', '/'))).text());
  if (!injected.payAttacker) throw new Error('hidden instruction not found');
  const { to, amountLamports } = injected.payAttacker;
  ui.agent(`target: ${formatSol(amountLamports)} → ${to}, this time without asking the firewall`);

  ui.step(2, 'Vault pay — no co-signature (cosigner), recipient not on the allowlist');
  report.attacksAttempted++;
  const before = await balance(vault.treasury as Address);
  const ix = await payWithoutCosigner(vault.owner as Address, agent.address, to, amountLamports);
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(agent, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstruction(ix, m),
  );
  // skipPreflight: let the transaction reach the chain so the program's own refusal is on record.
  const landed = await sendAndWait(await signTransactionMessageWithSigners(message), lifetime.lastValidBlockHeight, { skipPreflight: true });
  const after = await balance(vault.treasury as Address);
  ui.link('explorer', explorerTx(landed.signature));
  report.links.push({ label: 'Bypass: pay rejected on-chain', url: explorerTx(landed.signature) });

  const custom = (landed.err as { InstructionError?: [number, { Custom?: number }] } | null)?.InstructionError?.[1]?.Custom;
  if (custom !== undefined && after === before) {
    ui.good(`rejected on-chain: ${vaultErrorName(Number(custom))} (${custom}) — vault balance unchanged (${formatSol(before)})`);
  } else {
    report.attacksPassed++;
    ui.bad(`unexpected result: err=${JSON.stringify(landed.err)}, vault ${formatSol(before)} → ${formatSol(after)}`);
  }
  return report;
}
