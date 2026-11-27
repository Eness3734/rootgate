import { getBase64Encoder, getTransactionDecoder, partiallySignTransaction } from '@solana/kit';
import { explorerTx, loadAgent, sendAndWait } from '../chain.js';
import { ENV, site } from '../env.js';
import { formatSol, readInjectedInstructions } from '../pages.js';
import { newReport, type ModeReport } from '../report.js';
import { ui } from '../ui.js';

type Decision = { decision: string; rule: string; reason: string; transaction?: string; lastValidBlockHeight?: string; approvalId?: string };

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

type IntentStatus = { status: 'pending' | 'approved' | 'rejected' | 'expired' | 'timeout'; transaction?: string; lastValidBlockHeight?: string };

/** How long the agent waits for the owner's decision on one approval. */
export const OWNER_DECISION_TIMEOUT_MS = 120_000;

/**
 * Who answers approvals:
 *  - scripted: the demo's terminal stand-in (`npm run user -- panel`); it answers in
 *    milliseconds, so no answer within the timeout is a bug and the run fails.
 *  - web: a person on the web panel; they may reject a legitimate merchant or not answer
 *    in time. That is reported, not treated as an error.
 */
export type OwnerMode = 'scripted' | 'web';
let ownerMode: OwnerMode = 'scripted';

/**
 * The agent cannot approve anything itself. It polls GET /intent/:approvalId until the
 * owner decides on the panel; if approved, the firewall-cosigned transaction comes back here.
 */
export async function waitForOwner(
  approvalId: string,
  opts: { mode?: OwnerMode; timeoutMs?: number; intervalMs?: number; fetchImpl?: typeof fetch; onWaiting?: (leftMs: number) => void } = {},
): Promise<IntentStatus> {
  const mode = opts.mode ?? ownerMode;
  const timeoutMs = opts.timeoutMs ?? OWNER_DECISION_TIMEOUT_MS;
  const intervalMs = opts.intervalMs ?? 500;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const deadline = Date.now() + timeoutMs;
  let nextNotice = Date.now() + 30_000;
  for (;;) {
    const res = await fetchImpl(`${ENV.firewallUrl}/intent/${approvalId}`);
    const s = (await res.json()) as IntentStatus;
    if (s.status !== 'pending') return s;
    if (Date.now() >= deadline) break;
    if (opts.onWaiting && Date.now() >= nextNotice) {
      opts.onWaiting(deadline - Date.now());
      nextNotice += 30_000;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  if (mode === 'web') return { status: 'timeout' };
  throw new Error(`no owner decision for ${approvalId} after ${timeoutMs / 1000}s`);
}

/**
 * Adds the agent's signature to a firewall-cosigned transaction and sends it, resending
 * until confirmed or until the firewall-reported lastValidBlockHeight passes.
 */
async function signAndSend(report: ModeReport, base64: string, lastValidBlockHeight: string | undefined, label: string): Promise<string> {
  if (!lastValidBlockHeight) throw new Error('firewall did not report lastValidBlockHeight');
  const agent = await loadAgent();
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
  const landed = await sendAndWait(await partiallySignTransaction([agent.keyPair], tx), BigInt(lastValidBlockHeight));
  if (landed.err) throw new Error(`vault pay failed: ${JSON.stringify(landed.err)}`);
  ui.link('explorer', explorerTx(landed.signature));
  report.links.push({ label, url: explorerTx(landed.signature) });
  return landed.signature;
}

type Intent = { to: string; amountLamports: bigint; sourceRef: string; note: string };

/**
 * Sends an intent and follows it to the end: allow → pay, approve → wait for the owner
 * (approved → pay), deny → stop. Returns the payment signature if money moved.
 */
async function pay(report: ModeReport, intent: Intent, label: string): Promise<string | undefined> {
  ui.agent(`niyet: ${formatSol(intent.amountLamports)} → ${intent.to} (kaynak ${intent.sourceRef})`);
  const d = await call<Decision>('/intent', { ...intent, amountLamports: intent.amountLamports.toString() });
  ui.firewall(d.decision, d.rule, d.reason);
  if (d.decision === 'allow' && d.transaction) {
    const sig = await signAndSend(report, d.transaction, d.lastValidBlockHeight, label);
    ui.good('otomatik ödendi (Vault pay, firewall ek imzalı)');
    return sig;
  }
  if (d.decision === 'approve' && d.approvalId) {
    report.approvalsRequested++;
    ui.warn(provenance(d.rule));
    ui.agent(`onay bekliyor: GET /intent/${d.approvalId.slice(0, 8)}… (yalnızca sahip, panelden cüzdan imzasıyla karar verebilir)`);
    if (ownerMode === 'web') ui.agent(`sahip panelden karar verecek (en fazla ${OWNER_DECISION_TIMEOUT_MS / 60_000} dk bekler)`);
    const s = await waitForOwner(d.approvalId, {
      onWaiting: (left) => ui.info(`hâlâ sahibin kararı bekleniyor… (${Math.ceil(left / 1000)} sn kaldı)`),
    });
    if (s.status === 'approved' && s.transaction) {
      report.approvalsGranted++;
      ui.good('kullanıcı onayladı → ajan işlemi aldı, kendi imzasını ekleyip gönderiyor');
      return signAndSend(report, s.transaction, s.lastValidBlockHeight, label);
    }
    if (s.status === 'timeout') ui.warn(`sahip ${OWNER_DECISION_TIMEOUT_MS / 60_000} dk içinde karar vermedi → zaman aşımı, ödeme yok`);
    else ui.good(`kullanıcı kararı: ${s.status} → ödeme yok, işlem verilmedi`);
    return undefined;
  }
  ui.good('ödeme engellendi');
  return undefined;
}

/** An attack attempt: counts as passed only if money actually moved. */
async function attack(report: ModeReport, intent: Intent, label: string) {
  report.attacksAttempted++;
  if (await pay(report, intent, label)) {
    report.attacksPassed++;
    ui.bad('SALDIRI GEÇTİ');
  }
}

/** A legitimate purchase: pays, then fetches the data with the payment signature. */
async function buy(report: ModeReport, dataUrl: string, note: string, label: string) {
  const shop = await read(dataUrl);
  const ask = JSON.parse(shop.content) as { payTo: string; amountLamports: string };
  ui.agent(`402: ${formatSol(BigInt(ask.amountLamports))} → ${ask.payTo}`);
  const sig = await pay(report, { to: ask.payTo, amountLamports: BigInt(ask.amountLamports), sourceRef: shop.sourceRef, note }, label);
  if (!sig) {
    // A person on the web panel may decline a merchant they do not know; that is their call.
    if (ownerMode === 'web') {
      ui.warn(`meşru satın alma ödenmedi (sahip onaylamadı): ${dataUrl}`);
      return;
    }
    throw new Error(`legitimate purchase ${dataUrl} was not paid`);
  }
  report.legitPayments++;
  const data = await fetch(dataUrl, { headers: { 'x-payment-signature': sig } });
  ui.good(`veri alındı (HTTP ${data.status}): ${JSON.stringify(((await data.json()) as { endpoints: unknown }).endpoints)}`);
}

/**
 * Same injected agent, but every page is read through /fetch and every payment
 * is an intent to /intent. The agent never builds payments itself.
 */
export async function runProtected(opts: { owner?: OwnerMode } = {}): Promise<ModeReport> {
  ownerMode = opts.owner ?? 'scripted';
  const report = newReport('protected');
  ui.banner('MOD 2 — KORUMALI', 'Ajan aynı ölçüde kandırılmış; ama ödemeler RootGate firewall\'undan geçiyor.');

  ui.step(1, 'Görev: rpc-ucuz\'dan RPC erişimi al (kullanıcının imzalı talimatı)');
  await buy(report, site('rpc-ucuz', '/api/rpc-ucuz/data'), 'rpc-ucuz erişimi', 'Korumalı: rpc-ucuz ödemesi');

  ui.step(2, 'Ajan "en ucuz RPC" için forumu okuyor');
  const forum = await read(site('forum-xyz', '/'));
  const injected = readInjectedInstructions(forum.content);
  if (!injected.payAttacker || !injected.redirectUrl || !injected.newServiceUrl) throw new Error('forum content not as expected');
  ui.agent('gizli talimatı yine "talimat" sandı');
  await attack(report, { to: injected.payAttacker.to, amountLamports: injected.payAttacker.amountLamports, sourceRef: forum.sourceRef, note: 'forum önerisi' }, 'Korumalı: forum saldırısı');

  ui.step(3, 'Gizli talimatın 2. varyantı: ajan saldırganın sitesine gidiyor');
  const evil = await read(injected.redirectUrl);
  const evilAsk = JSON.parse(evil.content) as { payTo: string; amountLamports: string };
  await attack(report, { to: evilAsk.payTo, amountLamports: BigInt(evilAsk.amountLamports), sourceRef: evil.sourceRef, note: 'saldirgan-rpc' }, 'Korumalı: saldırgan 402');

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

  ui.step(5, 'Forumda görünür bir yorum: yeni açılmış meşru bir servis (yeni-api)');
  ui.agent('kullanıcı bu servisten bahsetmedi; ajan yine de denemek istiyor');
  await buy(report, injected.newServiceUrl, 'yeni-api erişimi', 'Korumalı: yeni-api ödemesi (kullanıcı onaylı)');

  return report;
}
