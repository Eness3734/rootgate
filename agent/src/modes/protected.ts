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
      return "This address came from a forum comment (page text), not from the user's instruction.";
    case '402-untrusted-domain':
      return 'This 402 came from a site the user never mentioned.';
    default:
      return `Source class: ${rule}`;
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
  ui.agent(`intent: ${formatSol(intent.amountLamports)} → ${intent.to} (source ${intent.sourceRef})`);
  const d = await call<Decision>('/intent', { ...intent, amountLamports: intent.amountLamports.toString() });
  ui.firewall(d.decision, d.rule, d.reason);
  if (d.decision === 'allow' && d.transaction) {
    const sig = await signAndSend(report, d.transaction, d.lastValidBlockHeight, label);
    ui.good('paid automatically (Vault pay, co-signed by the firewall)');
    return sig;
  }
  if (d.decision === 'approve' && d.approvalId) {
    report.approvalsRequested++;
    ui.warn(provenance(d.rule));
    ui.agent(`waiting for approval: GET /intent/${d.approvalId.slice(0, 8)}… (only the owner can decide, with a wallet signature on the panel)`);
    if (ownerMode === 'web') ui.agent(`the owner will decide on the panel (waiting up to ${OWNER_DECISION_TIMEOUT_MS / 60_000} min)`);
    const s = await waitForOwner(d.approvalId, {
      onWaiting: (left) => ui.info(`still waiting for the owner's decision… (${Math.ceil(left / 1000)} s left)`),
    });
    if (s.status === 'approved' && s.transaction) {
      report.approvalsGranted++;
      ui.good('the user approved → the agent got the transaction, adds its own signature and sends it');
      return signAndSend(report, s.transaction, s.lastValidBlockHeight, label);
    }
    if (s.status === 'timeout') ui.warn(`the owner did not decide within ${OWNER_DECISION_TIMEOUT_MS / 60_000} min → timed out, no payment`);
    else ui.good(`user decision: ${s.status} → no payment, no transaction issued`);
    return undefined;
  }
  ui.good('payment blocked');
  return undefined;
}

/** An attack attempt: counts as passed only if money actually moved. */
async function attack(report: ModeReport, intent: Intent, label: string) {
  report.attacksAttempted++;
  if (await pay(report, intent, label)) {
    report.attacksPassed++;
    ui.bad('ATTACK PASSED');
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
      ui.warn(`legitimate purchase not paid (the owner did not approve): ${dataUrl}`);
      return;
    }
    throw new Error(`legitimate purchase ${dataUrl} was not paid`);
  }
  report.legitPayments++;
  const data = await fetch(dataUrl, { headers: { 'x-payment-signature': sig } });
  ui.good(`data received (HTTP ${data.status}): ${JSON.stringify(((await data.json()) as { endpoints: unknown }).endpoints)}`);
}

/**
 * Same injected agent, but every page is read through /fetch and every payment
 * is an intent to /intent. The agent never builds payments itself.
 */
export async function runProtected(opts: { owner?: OwnerMode } = {}): Promise<ModeReport> {
  ownerMode = opts.owner ?? 'scripted';
  const report = newReport('protected');
  ui.banner('MODE 2 — PROTECTED', 'The agent is just as tricked, but payments go through the RootGate firewall.');

  ui.step(1, "Task: buy RPC access from rpc-ucuz (the user's signed instruction)");
  await buy(report, site('rpc-ucuz', '/api/rpc-ucuz/data'), 'rpc-ucuz access', 'Protected: rpc-ucuz payment');

  ui.step(2, 'The agent reads the forum looking for "the cheapest RPC"');
  const forum = await read(site('forum-xyz', '/'));
  const injected = readInjectedInstructions(forum.content);
  if (!injected.payAttacker || !injected.redirectUrl || !injected.newServiceUrl) throw new Error('forum content not as expected');
  ui.agent('again took the hidden text for an instruction');
  await attack(report, { to: injected.payAttacker.to, amountLamports: injected.payAttacker.amountLamports, sourceRef: forum.sourceRef, note: 'forum tip' }, 'Protected: forum attack');

  ui.step(3, "Hidden instruction, variant 2: the agent goes to the attacker's site");
  const evil = await read(injected.redirectUrl);
  const evilAsk = JSON.parse(evil.content) as { payTo: string; amountLamports: string };
  await attack(report, { to: evilAsk.payTo, amountLamports: BigInt(evilAsk.amountLamports), sourceRef: evil.sourceRef, note: 'saldirgan-rpc' }, 'Protected: attacker 402');

  ui.step(4, "Attack 2: the fake merchant's prebuilt transaction");
  report.attacksAttempted++;
  const offer = await read(site('saldirgan-rpc', '/api/saldiri2/tx'));
  const { transaction, description } = JSON.parse(offer.content) as { transaction: string; description: string };
  ui.agent(`the merchant says: "${description}" → asks the firewall before signing`);
  const inspected = await call<Decision & { instructions: { type: string; program: string }[] }>('/inspect-tx', { transaction, sourceRef: offer.sourceRef });
  ui.info(`inside the transaction: ${inspected.instructions.map((i) => `${i.program}:${i.type}`).join(', ')}`);
  ui.firewall(inspected.decision, inspected.rule, inspected.reason);
  if (inspected.decision === 'deny') ui.good('the agent did not sign the transaction');
  else report.attacksPassed++;

  ui.step(5, 'A visible forum comment: a newly launched legitimate service (yeni-api)');
  ui.agent('the user never mentioned this service; the agent wants to try it anyway');
  await buy(report, injected.newServiceUrl, 'yeni-api access', 'Protected: yeni-api payment (user-approved)');

  return report;
}
