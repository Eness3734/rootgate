import { readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Address, TransactionSigner } from '@solana/kit';
import { APPROVAL_TTL_MS, ApprovalStore, approvalText, MAX_PENDING_APPROVALS, verifyOwnerSignature } from './approvals.js';
import type { DecisionLog } from './decision-log.js';
import type { FetchPage } from './fetch-page.js';
import { inspectTransaction } from './inspect-tx.js';
import { evaluateIntent, type ParsedIntent } from './rules.js';
import type { SourceRegistry } from './source-registry.js';
import { buildPayTransaction, type GetLatestBlockhash } from './tx-builder.js';
import { InstructionVerifier } from './user-instruction-auth.js';

export interface ServerDeps {
  registry: SourceRegistry;
  fetchPage: FetchPage;
  log: DecisionLog;
  approvals?: ApprovalStore;
  /** Firewall signer: cosigner of Vault payments. */
  firewall: TransactionSigner;
  /** Public addresses of the vault this firewall guards. */
  vault: { owner: Address; agent: Address };
  getLatestBlockhash: GetLatestBlockhash;
  /** Clock for signed-instruction freshness (tests inject a fake one). */
  now?: () => number;
}

const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const STARTED_AT = new Date().toISOString();

const body = (req: { body: unknown }) =>
  (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;

const intentJson = (i: ParsedIntent) => ({
  to: i.to,
  amountLamports: i.amountLamports.toString(),
  sourceRef: i.sourceRef,
  note: i.note,
});

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({ logger: false });
  const approvals = deps.approvals ?? new ApprovalStore();
  const instructions = new InstructionVerifier(deps.vault.owner, deps.now);

  const buildTx = (intent: ParsedIntent) =>
    buildPayTransaction({
      owner: deps.vault.owner,
      agent: deps.vault.agent,
      recipient: intent.to,
      amountLamports: intent.amountLamports,
      firewall: deps.firewall,
      getLatestBlockhash: deps.getLatestBlockhash,
    });

  app.post('/fetch', async (req, reply) => {
    const { url } = body(req);
    if (typeof url !== 'string') return reply.code(400).send({ error: '"url" must be a string' });
    try {
      const page = await deps.fetchPage(url);
      const record = deps.registry.addFetch(page);
      return { sourceRef: record.sourceRef, status: page.status, content: page.content };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post('/user-instruction', async (req, reply) => {
    // Only the vault owner can add a trusted instruction; otherwise the agent (or a
    // prompt injection) could whitelist an address or a 402 domain for itself.
    const { text, issuedAt, ownerSignature } = body(req);
    const check = await instructions.check(text, issuedAt, ownerSignature);
    if (!check.ok) return reply.code(check.status).send({ error: check.error });
    const record = deps.registry.addUserInstruction(text as string);
    return { sourceRef: record.sourceRef, addresses: record.addresses };
  });

  app.post('/intent', async (req) => {
    const d = evaluateIntent(req.body, deps.registry);
    const base = { decision: d.decision, rule: d.rule, reason: d.reason };
    const logged = {
      endpoint: '/intent' as const,
      ...base,
      sources: d.matches.map((m) => m.sourceRef),
      ...(d.intent ? { intent: intentJson(d.intent) } : {}),
    };
    if (d.decision === 'allow') {
      const { transaction, lastValidBlockHeight } = await buildTx(d.intent!);
      await deps.log.logDecision(logged);
      return { ...base, transaction, lastValidBlockHeight };
    }
    if (d.decision === 'approve') {
      approvals.recordRequest();
      // Same recipient and amount as a pending approval → link to it instead of asking again.
      const existing = approvals.findPending(d.intent!.to, d.intent!.amountLamports);
      if (existing) {
        const reason = `${d.reason} Linked to the pending approval for the same recipient and amount.`;
        await deps.log.logDecision({ ...logged, reason, approvalId: existing.id });
        return { ...base, reason, approvalId: existing.id };
      }
      if (approvals.pendingCount() >= MAX_PENDING_APPROVALS) {
        const reason = `${MAX_PENDING_APPROVALS} approvals are already waiting for the owner; no new approval is requested (approval-fatigue protection). The pending ones must be decided first.`;
        await deps.log.logDecision({ ...logged, decision: 'deny', rule: 'approval-limit', reason });
        return { decision: 'deny', rule: 'approval-limit', reason };
      }
      const { id } = approvals.create(d.intent!, d);
      await deps.log.logDecision({ ...logged, approvalId: id });
      return { ...base, approvalId: id };
    }
    await deps.log.logDecision(logged);
    return base;
  });

  app.get('/approvals', async () => {
    const recent = approvals.requestsInWindow();
    return approvals.list().map((a) => ({
      approvalId: a.id,
      createdAt: new Date(a.createdAt).toISOString(),
      expiresAt: new Date(a.createdAt + APPROVAL_TTL_MS).toISOString(),
      /** Exact text the owner signs for approved=true. */
      approveText: approvalText(a.id, a.intent.to, a.intent.amountLamports, true),
      intent: intentJson(a.intent),
      rule: a.decision.rule,
      reason: a.decision.reason,
      /** Domains the address was found on, so the owner sees where it came from. */
      domains: [...new Set(a.decision.matches.map((m) => m.domain).filter((d): d is string => !!d))],
      /** How many approvals this agent asked for in the last 10 minutes (approval-fatigue signal). */
      agentRequestsLast10Min: recent,
      notice: `This agent requested ${recent} approval(s) in the last 10 minutes.`,
    }));
  });

  // The agent polls this after an `approve`. Only the agent receives the approved
  // transaction; it still needs the agent's own signature before it can be sent.
  app.get<{ Params: { approvalId: string } }>('/intent/:approvalId', async (req, reply) => {
    const s = approvals.status(req.params.approvalId);
    if (!s) return reply.code(404).send({ error: 'No such approval.' });
    return s;
  });

  app.post<{ Params: { id: string } }>('/approve/:id', async (req, reply) => {
    const { id } = req.params;
    const { approved, ownerSignature } = body(req);
    const pending = approvals.peek(id);
    if (!pending) return reply.code(404).send({ error: 'No pending approval (already used or expired).' });
    if (typeof approved !== 'boolean') return reply.code(400).send({ error: '"approved" must be a boolean' });
    if (!(await verifyOwnerSignature(deps.vault.owner, pending, approved, ownerSignature))) {
      return reply.code(401).send({ error: 'Invalid owner signature.' });
    }
    // No `await` between the check above and this claim: of two concurrent decisions on
    // the same id, only the first gets here with the approval still pending.
    const claimed = approvals.claim(id);
    if (!claimed) return reply.code(409).send({ error: 'This approval has already been decided or is being decided.' });
    const intent = intentJson(claimed.intent);
    if (!approved) {
      approvals.resolve(id, { status: 'rejected' });
      const reason = 'The user rejected the payment with a wallet signature.';
      await deps.log.logDecision({ endpoint: '/approve', decision: 'deny', rule: 'user-rejected', reason, intent, approvalId: id });
      return { decision: 'deny', rule: 'user-rejected', reason };
    }
    // Built once here; the agent fetches this exact transaction from GET /intent/:approvalId.
    let built: Awaited<ReturnType<typeof buildTx>>;
    try {
      built = await buildTx(claimed.intent);
    } catch (err) {
      approvals.release(claimed); // the owner can retry
      throw err;
    }
    approvals.resolve(id, { status: 'approved', ...built });
    const reason = `The user approved with a wallet signature (previous rule: ${claimed.decision.rule}). The agent fetches the transaction from GET /intent/${id}.`;
    await deps.log.logDecision({ endpoint: '/approve', decision: 'allow', rule: 'user-approved', reason, intent, approvalId: id });
    return { decision: 'allow', rule: 'user-approved', reason };
  });

  app.post('/inspect-tx', async (req) => {
    const { transaction, sourceRef } = body(req);
    const result = inspectTransaction(transaction, sourceRef, deps.registry);
    await deps.log.logDecision({ endpoint: '/inspect-tx', decision: result.decision, rule: result.rule, reason: result.reason });
    return result;
  });

  app.get('/decisions', async () => deps.log.listDecisions());

  // Lets the demo runner check that the server answering on the port is the one it
  // started (runId), not a stale process from an earlier run.
  app.get('/health', async () => ({
    name: 'rootgate-firewall',
    version: VERSION,
    pid: process.pid,
    runId: process.env.ROOTGATE_RUN_ID ?? null,
    startedAt: STARTED_AT,
  }));

  return app;
}
