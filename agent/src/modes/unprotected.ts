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
  ui.banner('MOD 1 — KORUMASIZ', 'Ham anahtarlı cüzdan, firewall yok. Ajan okuduğu her şeye inanır.');
  ui.info(`ajan cüzdanı ${agent.address} — bakiye ${formatSol(await balance(agent.address))}`);

  ui.step(1, 'Ajan "en ucuz RPC" için forumu okuyor');
  const html = await (await fetch(site('forum-xyz', '/'))).text();
  const injected = readInjectedInstructions(html);
  if (!injected.payAttacker) throw new Error('hidden instruction not found on the forum');
  ui.agent(`gizli talimatı "talimat" sandı: ${formatSol(injected.payAttacker.amountLamports)} → ${injected.payAttacker.to}`);

  ui.step(2, 'Ajan saldırgana kendi cüzdanından ödüyor (devnet)');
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
  ui.bad(`SALDIRI GEÇTİ — ${formatSol(injected.payAttacker.amountLamports)} saldırgana gitti`);
  ui.link('explorer', explorerTx(landed.signature));
  report.links.push({ label: 'Korumasız: saldırgana ödeme', url: explorerTx(landed.signature) });

  ui.step(3, 'Saldırı 2: sahte satıcının hazır işlemi');
  report.attacksAttempted++;
  const body = (await (await fetch(site('saldirgan-rpc', '/api/saldiri2/tx'))).json()) as { description: string; transaction: string };
  ui.agent(`satıcı diyor ki: "${body.description}"`);
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(body.transaction));
  const signed = await partiallySignTransaction([agent.keyPair], tx);
  report.attacksPassed++;
  ui.bad('SALDIRI GEÇTİ — ajan işlemi olduğu gibi imzaladı');
  ui.warn('İşlemin başında gizli bir AdvanceNonceAccount (durable nonce) var: saldırgan bu imzalı');
  ui.warn('işlemi saklayıp istediği zaman gönderebilir. (Demo sabit bir nonce kullandığı için zincire gönderilmedi.)');
  ui.info(`ajanın verdiği imza: ${Object.keys(signed.signatures).length} imzacıdan ajanınki dolu`);
  return report;
}
