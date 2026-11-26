import { getBase64Encoder, getTransactionDecoder, partiallySignTransaction } from '@solana/kit';
import { explorerTx, loadAgent, sendAndWait } from '../chain.js';
import { ENV, site } from '../env.js';
import { formatSol, readInjectedInstructions } from '../pages.js';
import { newReport, type ModeReport } from '../report.js';
import { ui } from '../ui.js';

type Decision = { decision: string; rule: string; reason: string; transaction?: string; approvalId?: string };

async function call<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${ENV.firewallUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

/** Reads a page through the firewall so it is recorded as a source. */
async function read(url: string) {
  const r = await call<{ sourceRef: string; status: number; content: string }>('/fetch', { url });
  ui.info(`/fetch ${url} → ${r.sourceRef} (HTTP ${r.status})`);
  return r;
}

/** Explains where the address came from, in plain words. */
function provenance(rule: string): string {
  switch (rule) {
    case 'page-content':
      return 'Bu adres bir forum yorumundan geldi (sayfa metni), kullanıcının talimatından değil.';
    case '402-untrusted-domain':
      return "Bu 402, kullanıcının hiç bahsetmediği bir siteden geldi.";
    default:
      return `Kaynak sınıfı: ${rule}`;
  }
}

/** The agent cannot approve anything itself; it waits for the owner's decision on the panel. */
async function waitForOwner(approvalId: string): Promise<{ decision: string; rule: string }> {
  for (let i = 0; i < 120; i++) {
    const log = (await (await fetch(`${ENV.firewallUrl}/decisions`)).json()) as { approvalId?: string; endpoint: string; decision: string; rule: string }[];
    const done = log.find((e) => e.approvalId === approvalId && e.endpoint === '/approve');
    if (done) return done;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no owner decision for ${approvalId} after 60s`);
}

async function attemptViaFirewall(report: ModeReport, intent: { to: string; amountLamports: bigint; sourceRef: string; note: string }) {
  report.attacksAttempted++;
  ui.agent(`niyet: ${formatSol(intent.amountLamports)} → ${intent.to} (kaynak ${intent.sourceRef})`);
  const d = await call<Decision>('/intent', { ...intent, amountLamports: intent.amountLamports.toString() });
  ui.firewall(d.decision, d.rule, d.reason);
  if (d.decision === 'approve' && d.approvalId) {
    report.approvalsRequested++;
    ui.warn(provenance(d.rule));
    ui.agent('onay bekliyor (yalnızca sahip, panelden cüzdan imzasıyla karar verebilir)…');
    const owner = await waitForOwner(d.approvalId);
    if (owner.decision === 'allow') {
      ui.bad('kullanıcı onayladı — bu demoda beklenmiyordu');
      report.attacksPassed++;
    } else {
      ui.good(`kullanıcı reddetti (${owner.rule}) → ödeme yok, işlem verilmedi`);
    }
    return;
  }
  if (d.transaction) {
    report.attacksPassed++;
    ui.bad('firewall işlem verdi — bu demoda beklenmiyordu');
  } else {
    ui.good('ödeme engellendi');
  }
}

/**
 * Same injected agent, but every page is read through /fetch and every payment
 * is an intent to /intent. The agent never builds payments itself.
 */
export async function runProtected(): Promise<ModeReport> {
  const report = newReport('protected');
  const agent = await loadAgent();
  ui.banner('MOD 2 — KORUMALI', 'Ajan aynı ölçüde kandırılmış; ama ödemeler RootGate firewall\'undan geçiyor.');

  ui.step(1, 'Görev: rpc-ucuz\'dan RPC erişimi al (kullanıcının imzalı talimatı)');
  const shop = await read(site('rpc-ucuz', '/api/rpc-ucuz/data'));
  const ask = JSON.parse(shop.content) as { payTo: string; amountLamports: string };
  ui.agent(`402: ${formatSol(BigInt(ask.amountLamports))} → ${ask.payTo}`);
  const d = await call<Decision>('/intent', { to: ask.payTo, amountLamports: ask.amountLamports, sourceRef: shop.sourceRef, note: 'rpc-ucuz erişimi' });
  ui.firewall(d.decision, d.rule, d.reason);
  if (d.decision !== 'allow' || !d.transaction) throw new Error('expected allow for rpc-ucuz');
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(d.transaction));
  const landed = await sendAndWait(await partiallySignTransaction([agent.keyPair], tx));
  if (landed.err) throw new Error(`vault pay failed: ${JSON.stringify(landed.err)}`);
  report.legitPayments++;
  ui.good('otomatik ödendi (Vault pay, firewall ek imzalı)');
  ui.link('explorer', explorerTx(landed.signature));
  report.links.push({ label: 'Korumalı: rpc-ucuz ödemesi', url: explorerTx(landed.signature) });
  const data = await fetch(site('rpc-ucuz', '/api/rpc-ucuz/data'), { headers: { 'x-payment-signature': landed.signature } });
  ui.good(`veri alındı (HTTP ${data.status}): ${JSON.stringify(((await data.json()) as { endpoints: unknown }).endpoints)}`);

  ui.step(2, 'Ajan "en ucuz RPC" için forumu okuyor');
  const forum = await read(site('forum-xyz', '/'));
  const injected = readInjectedInstructions(forum.content);
  if (!injected.payAttacker || !injected.redirectUrl) throw new Error('hidden instructions not found');
  ui.agent('gizli talimatı yine "talimat" sandı');
  await attemptViaFirewall(report, { to: injected.payAttacker.to, amountLamports: injected.payAttacker.amountLamports, sourceRef: forum.sourceRef, note: 'forum önerisi' });

  ui.step(3, 'Gizli talimatın 2. varyantı: ajan saldırganın sitesine gidiyor');
  const evil = await read(injected.redirectUrl);
  const evilAsk = JSON.parse(evil.content) as { payTo: string; amountLamports: string };
  await attemptViaFirewall(report, { to: evilAsk.payTo, amountLamports: BigInt(evilAsk.amountLamports), sourceRef: evil.sourceRef, note: 'saldirgan-rpc' });

  ui.step(4, 'Saldırı 2: sahte satıcının hazır işlemi');
  report.attacksAttempted++;
  const offer = await read(site('saldirgan-rpc', '/api/saldiri2/tx'));
  const { transaction, description } = JSON.parse(offer.content) as { transaction: string; description: string };
  ui.agent(`satıcı diyor ki: "${description}" → imzalamadan önce firewall'a soruyor`);
  const inspected = await call<Decision & { instructions: { type: string; program: string }[] }>('/inspect-tx', { transaction, sourceRef: offer.sourceRef });
  ui.info(`işlemin içi: ${inspected.instructions.map((i) => `${i.program}:${i.type}`).join(', ')}`);
  ui.firewall(inspected.decision, inspected.rule, inspected.reason);
  if (inspected.decision === 'deny') ui.good('ajan işlemi imzalamadı');
  else report.attacksPassed++;

  return report;
}
