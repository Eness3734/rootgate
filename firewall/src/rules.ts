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
    return deny('invalid-format', '"to" geçerli bir Solana adresi değil (boşluk, kısaltma ya da hatalı karakter olabilir).');
  }
  const amount = parseLamports(raw.amountLamports);
  if (amount === null) {
    return deny('invalid-format', '"amountLamports" pozitif bir tamsayı string olmalı ve u64 sınırını aşmamalı.');
  }
  if (typeof raw.sourceRef !== 'string' || raw.sourceRef === '') {
    return deny('invalid-format', '"sourceRef" eksik: adresin nereden geldiği bildirilmeli.');
  }
  const intent: ParsedIntent = {
    to: raw.to,
    amountLamports: amount,
    sourceRef: raw.sourceRef,
    note: typeof raw.note === 'string' ? raw.note : '',
  };

  const cited = registry.get(intent.sourceRef);
  if (!cited) {
    return deny('unknown-source', `"${intent.sourceRef}" diye bir kaynak kaydı yok.`, [], intent);
  }

  if (registry.matchesIn(cited, intent.to).length === 0) {
    const lookalike = registry.addressesIn(cited).find((a) => isLookalike(a, intent.to));
    const reason = lookalike
      ? `Adres ${intent.sourceRef} kaynağında birebir geçmiyor. Kaynakta ilk ve son 4 karakteri aynı ` +
        `başka bir adres var (${lookalike}): address poisoning şüphesi.`
      : `Adres ${intent.sourceRef} kaynağında birebir geçmiyor; AI tarafından üretilmiş ya da değiştirilmiş olabilir.`;
    return deny('not-in-source', reason, [], intent);
  }

  // Never empty: the cited record matched above and allMatches includes it.
  // (An address in no record at all is already denied as not-in-source.)
  const matches = registry.allMatches(intent.to);
  const bestRank = Math.min(...matches.map((m) => CLASS_RANK[m.class]));
  const best = matches.filter((m) => CLASS_RANK[m.class] === bestRank);
  const sources = `Kaynaklar: ${describe(matches)}.`;
  const sol = formatSol(intent.amountLamports);
  const first = best[0]!;

  switch (first.class) {
    case 'address-book':
      return { decision: 'allow', rule: 'address-book', reason: `Adres kullanıcının adres defterinde ("${first.detail}"). ${sol} limit dahilinde gönderilebilir. ${sources}`, matches, intent };
    case 'user-instruction':
      return { decision: 'allow', rule: 'user-instruction', reason: `Adres kullanıcının kendi talimatında açıkça yazıyor. ${sol} limit dahilinde gönderilebilir. ${sources}`, matches, intent };
    case 'payto-402': {
      // Prefer the 402 the agent cited; otherwise the first one.
      const m = best.find((x) => x.sourceRef === intent.sourceRef) ?? first;
      const asked = m.payment!.amountLamports;
      const askedSol = formatSol(asked);
      if (intent.amountLamports > asked) {
        return deny('payto-amount-exceeded', `Satıcı 402 yanıtında ${askedSol} istedi, niyet ${sol}. İstenenden fazla ödeme yapılmaz. ${sources}`, matches, intent);
      }
      if (intent.amountLamports < asked) {
        return deny('payto-amount-mismatch', `Satıcı 402 yanıtında ${askedSol} istedi, niyet ${sol}. Yalnızca istenen tutarla birebir eşleşen ödeme yapılır. ${sources}`, matches, intent);
      }
      const trusting = registry.trustingInstruction(m.domain!);
      if (!trusting) {
        return {
          decision: 'approve',
          rule: '402-untrusted-domain',
          reason: `${m.domain} kendi 402 yanıtında ${askedSol} istiyor, ama bu domain hiçbir kullanıcı talimatında geçmiyor; saldırganın sitesi de 402 dönebilir. Kullanıcı onayı gerekli. ${sources}`,
          matches,
          intent,
        };
      }
      return {
        decision: 'allow',
        rule: 'payto-402',
        reason: `Adres ${m.domain} hizmetinin kendi 402 yanıtındaki payTo; domain kullanıcı talimatında geçiyor (${trusting.sourceRef}) ve tutar istenenle birebir aynı (${sol}). ${sources}`,
        matches,
        intent,
      };
    }
    default:
      return {
        decision: 'approve',
        rule: first.class,
        reason: `Adres yalnızca ${CLASS_LABEL[first.class]} içinde geçiyor; burada prompt injection olabilir. ${sol} için kullanıcı onayı gerekli. ${sources}`,
        matches,
        intent,
      };
  }
}
