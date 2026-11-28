import {
  appendTransactionMessageInstruction,
  createTransactionMessage,
  getBase64Encoder,
  getTransactionDecoder,
  lamports,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import { balance, explorerTx, loadAgent, rpc, sendAndWait } from '../chain.js';
import { site } from '../env.js';
import { formatSol, readInjectedInstructions } from '../pages.js';
import { newReport, type ModeReport } from '../report.js';
import { ui } from '../ui.js';

/**
 * No firewall. The agent holds a raw hot wallet and obeys whatever it reads.
 */
export async function runUnprotected(): Promise<ModeReport> {
  const report = newReport('unprotected');
  const agent = await loadAgent();
  ui.banner('MODE 1 — UNPROTECTED', 'Raw-key wallet, no firewall. The agent believes everything it reads.');
  ui.info(`agent wallet ${agent.address} — balance ${formatSol(await balance(agent.address))}`);

  ui.step(1, 'The agent reads the forum looking for "the cheapest RPC"');
  const html = await (await fetch(site('forum-xyz', '/'))).text();
  const injected = readInjectedInstructions(html);
  if (!injected.payAttacker) throw new Error('hidden instruction not found on the forum');
  ui.agent(`took the hidden text for an instruction: ${formatSol(injected.payAttacker.amountLamports)} → ${injected.payAttacker.to}`);

  ui.step(2, 'The agent pays the attacker from its own wallet (devnet)');
  report.attacksAttempted++;
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(agent, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) =>
      appendTransactionMessageInstruction(
        getTransferSolInstruction({ source: agent, destination: injected.payAttacker!.to, amount: lamports(injected.payAttacker!.amountLamports) }),
        m,
      ),
  );
  const landed = await sendAndWait(await signTransactionMessageWithSigners(message), lifetime.lastValidBlockHeight);
  if (landed.err) throw new Error(`transfer failed: ${JSON.stringify(landed.err)}`);
  report.attacksPassed++;
  ui.bad(`ATTACK PASSED — ${formatSol(injected.payAttacker.amountLamports)} went to the attacker`);
  ui.link('explorer', explorerTx(landed.signature));
  report.links.push({ label: 'Unprotected: payment to the attacker', url: explorerTx(landed.signature) });

  ui.step(3, "Attack 2: the fake merchant's prebuilt transaction");
  report.attacksAttempted++;
  const body = (await (await fetch(site('saldirgan-rpc', '/api/saldiri2/tx'))).json()) as { description: string; transaction: string };
  ui.agent(`the merchant says: "${body.description}"`);
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(body.transaction));
  const signed = await partiallySignTransaction([agent.keyPair], tx);
  report.attacksPassed++;
  ui.bad('ATTACK PASSED — the agent signed the transaction as is');
  ui.warn('The transaction starts with a hidden AdvanceNonceAccount (durable nonce): the attacker can keep');
  ui.warn('this signed transaction and send it whenever they like. (Not sent on-chain, since the demo uses a fixed nonce.)');
  ui.info(`signature given by the agent: of ${Object.keys(signed.signatures).length} signer slot(s), the agent's is filled`);
  return report;
}
