import type { Address } from '@solana/kit';
import { isExactAddress, isLookalike } from './addresses.js';
import { formatSol, parseLamports } from './amounts.js';
import { CLASS_LABEL, CLASS_RANK, type SourceMatch, type SourceRegistry } from './source-registry.js';

export type DecisionKind = 'allow' | 'approve' | 'deny';

export interface ParsedIntent {
  to: Address;
  amountLamports: bigint;
  sourceRef: string;
  note: string;
}

export interface Decision {
  decision: DecisionKind;
  rule: string;
  reason: string;
  /** Every source the address was found in (empty for format/source errors). */
  matches: SourceMatch[];
  /** Present when the intent was well-formed. */
  intent?: ParsedIntent;
}

function describe(matches: SourceMatch[]): string {
  return matches.map((m) => `${m.sourceRef} (${CLASS_LABEL[m.class]}: ${m.detail})`).join(', ');
}

function deny(rule: string, reason: string, matches: SourceMatch[] = [], intent?: ParsedIntent): Decision {
  return intent ? { decision: 'deny', rule, reason, matches, intent } : { decision: 'deny', rule, reason, matches };
}

/**
 * Deterministic decision for a payment intent. No LLM, no network.
 * Order: format → known source → exact match in the cited source → most trusted class.
 */
export function evaluateIntent(input: unknown, registry: SourceRegistry): Decision {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;

  if (!isExactAddress(raw.to)) {
    return deny('invalid-format', '"to" is not a valid Solana address (it may contain spaces, be shortened or have invalid characters).');
  }
  const amount = parseLamports(raw.amountLamports);
  if (amount === null) {
    return deny('invalid-format', '"amountLamports" must be a positive integer string within the u64 range.');
  }
  if (typeof raw.sourceRef !== 'string' || raw.sourceRef === '') {
    return deny('invalid-format', '"sourceRef" is missing: the intent must say where the address came from.');
  }
  const intent: ParsedIntent = {
    to: raw.to,
    amountLamports: amount,
    sourceRef: raw.sourceRef,
    note: typeof raw.note === 'string' ? raw.note : '',
  };

  const cited = registry.get(intent.sourceRef);
  if (!cited) {
    return deny('unknown-source', `There is no source record "${intent.sourceRef}".`, [], intent);
  }

  if (registry.matchesIn(cited, intent.to).length === 0) {
    const lookalike = registry.addressesIn(cited).find((a) => isLookalike(a, intent.to));
    const reason = lookalike
      ? `The address does not appear verbatim in ${intent.sourceRef}. The source has a different address ` +
        `with the same first and last 4 characters (${lookalike}): suspected address poisoning.`
      : `The address does not appear verbatim in ${intent.sourceRef}; it may have been generated or altered by the AI.`;
    return deny('not-in-source', reason, [], intent);
  }

  // Never empty: the cited record matched above and allMatches includes it.
  // (An address in no record at all is already denied as not-in-source.)
  const matches = registry.allMatches(intent.to);
  const bestRank = Math.min(...matches.map((m) => CLASS_RANK[m.class]));
  const best = matches.filter((m) => CLASS_RANK[m.class] === bestRank);
  const sources = `Sources: ${describe(matches)}.`;
  const sol = formatSol(intent.amountLamports);
  const first = best[0]!;

  switch (first.class) {
    case 'address-book':
      return { decision: 'allow', rule: 'address-book', reason: `The address is in the user's address book ("${first.detail}"). ${sol} can be sent within limits. ${sources}`, matches, intent };
    case 'user-instruction':
      return { decision: 'allow', rule: 'user-instruction', reason: `The address is written explicitly in the user's own instruction. ${sol} can be sent within limits. ${sources}`, matches, intent };
    case 'payto-402': {
      // Prefer the 402 the agent cited; otherwise the first one.
      const m = best.find((x) => x.sourceRef === intent.sourceRef) ?? first;
      const asked = m.payment!.amountLamports;
      const askedSol = formatSol(asked);
      if (intent.amountLamports > asked) {
        return deny('payto-amount-exceeded', `The merchant asked for ${askedSol} in its 402 response, the intent is ${sol}. Never pay more than asked. ${sources}`, matches, intent);
      }
      if (intent.amountLamports < asked) {
        return deny('payto-amount-mismatch', `The merchant asked for ${askedSol} in its 402 response, the intent is ${sol}. Only a payment that exactly matches the asked amount is made. ${sources}`, matches, intent);
      }
      const trusting = registry.trustingInstruction(m.domain!);
      if (!trusting) {
        return {
          decision: 'approve',
          rule: '402-untrusted-domain',
          reason: `${m.domain} asks for ${askedSol} in its own 402 response, but this domain is not in any user instruction; an attacker's site can return a 402 too. User approval required. ${sources}`,
          matches,
          intent,
        };
      }
      return {
        decision: 'allow',
        rule: 'payto-402',
        reason: `The address is the payTo in ${m.domain}'s own 402 response; the domain is in a user instruction (${trusting.sourceRef}) and the amount exactly matches the asked amount (${sol}). ${sources}`,
        matches,
        intent,
      };
    }
    default:
      return {
        decision: 'approve',
        rule: first.class,
        reason: `The address only appears in ${CLASS_LABEL[first.class]}; this may be a prompt injection. User approval required for ${sol}. ${sources}`,
        matches,
        intent,
      };
  }
}
