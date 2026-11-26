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
  ui.banner('MOD 3 — FIREWALL\'U ATLAMA', 'Kandırılmış ajan firewall\'u hiç çağırmadan Vault\'a kendi anahtarıyla pay gönderiyor.');

  ui.step(1, 'Ajan forumdaki gizli talimatı okuyor');
  const injected = readInjectedInstructions(await (await fetch(site('forum-xyz', '/'))).text());
  if (!injected.payAttacker) throw new Error('hidden instruction not found');
  const { to, amountLamports } = injected.payAttacker;
  ui.agent(`hedef: ${formatSol(amountLamports)} → ${to}, bu sefer firewall'a sormadan`);

  ui.step(2, 'Vault pay — ek imza (cosigner) yok, alıcı allowlist\'te değil');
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
  report.links.push({ label: 'Atlama: zincirde reddedilen pay', url: explorerTx(landed.signature) });

  const custom = (landed.err as { InstructionError?: [number, { Custom?: number }] } | null)?.InstructionError?.[1]?.Custom;
  if (custom !== undefined && after === before) {
    ui.good(`zincir reddetti: ${vaultErrorName(Number(custom))} (${custom}) — kasa bakiyesi değişmedi (${formatSol(before)})`);
  } else {
    report.attacksPassed++;
    ui.bad(`beklenmeyen sonuç: err=${JSON.stringify(landed.err)}, kasa ${formatSol(before)} → ${formatSol(after)}`);
  }
  return report;
}
