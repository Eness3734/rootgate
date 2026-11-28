import { readFileSync } from 'node:fs';
import type { Address } from '@solana/kit';
import { extractAddresses, isExactAddress } from './addresses.js';
import { extractInstructionHosts, hostMatches } from './domains.js';
import type { FetchedPage, PaymentRequest } from './fetch-page.js';

/** Where an address came from, most trusted first. Mirrors CLAUDE.md "Kaynak sınıfları" (source classes). */
export type SourceClass =
  | 'address-book'
  | 'user-instruction'
  | 'payto-402'
  | 'page-content'
  | 'api-response'
  | 'other-domain';

export const CLASS_RANK: Record<SourceClass, number> = {
  'address-book': 0,
  'user-instruction': 1,
  'payto-402': 2,
  'page-content': 3,
  'api-response': 3,
  'other-domain': 3,
};

export const CLASS_LABEL: Record<SourceClass, string> = {
  'address-book': 'address book',
  'user-instruction': 'user instruction',
  'payto-402': '402 payTo',
  'page-content': 'page text',
  'api-response': 'API response',
  'other-domain': 'another domain',
};

export const ADDRESS_BOOK_REF = 'address-book';

export interface AddressBookEntry {
  label: string;
  address: Address;
}

export interface FetchRecord {
  kind: 'fetch';
  sourceRef: string;
  url: string;
  domain: string;
  finalDomain: string;
  status: number;
  contentType: string;
  content: string;
  /** Class of addresses found in the body text. */
  contentClass: SourceClass;
  contentAddresses: Address[];
  payment?: PaymentRequest & { sameDomain: boolean };
}

export interface InstructionRecord {
  kind: 'user-instruction';
  sourceRef: string;
  text: string;
  addresses: Address[];
  /** Hosts from full URLs in the instruction (see extractInstructionHosts); their 402 payTo is trusted. */
  domains: string[];
}

export interface AddressBookRecord {
  kind: 'address-book';
  sourceRef: typeof ADDRESS_BOOK_REF;
  entries: AddressBookEntry[];
}

export type SourceRecord = FetchRecord | InstructionRecord | AddressBookRecord;

/** One place an address appears, with the class that place gives it. */
export interface SourceMatch {
  sourceRef: string;
  class: SourceClass;
  detail: string;
  /** Hostname of the fetched page (fetch matches only). */
  domain?: string;
  payment?: PaymentRequest & { sameDomain: boolean };
}

export function loadAddressBook(path: string): AddressBookEntry[] {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(raw)) throw new Error('address book must be a JSON array');
  return raw.map((entry, i) => {
    const { label, address } = (entry ?? {}) as Record<string, unknown>;
    if (typeof label !== 'string' || !isExactAddress(address)) {
      throw new Error(`address book entry ${i} must be { label: string, address: <valid address> }`);
    }
    return { label, address };
  });
}

function hostOf(url: string): string {
  return new URL(url).hostname.toLowerCase();
}

export class SourceRegistry {
  private readonly records = new Map<string, SourceRecord>();
  private counter = 0;

  constructor(addressBook: AddressBookEntry[] = []) {
    this.records.set(ADDRESS_BOOK_REF, {
      kind: 'address-book',
      sourceRef: ADDRESS_BOOK_REF,
      entries: addressBook,
    });
  }

  private nextRef(): string {
    this.counter += 1;
    return `src_${this.counter}`;
  }

  addFetch(page: FetchedPage): FetchRecord {
    const domain = hostOf(page.url);
    const finalDomain = hostOf(page.finalUrl);
    const sameDomain = domain === finalDomain;
    const isJson = /json/i.test(page.contentType);
    const record: FetchRecord = {
      kind: 'fetch',
      sourceRef: this.nextRef(),
      url: page.url,
      domain,
      finalDomain,
      status: page.status,
      contentType: page.contentType,
      content: page.content,
      contentClass: !sameDomain ? 'other-domain' : isJson ? 'api-response' : 'page-content',
      contentAddresses: extractAddresses(page.content),
    };
    if (page.paymentRequest) record.payment = { ...page.paymentRequest, sameDomain };
    this.records.set(record.sourceRef, record);
    return record;
  }

  addUserInstruction(text: string): InstructionRecord {
    const record: InstructionRecord = {
      kind: 'user-instruction',
      sourceRef: this.nextRef(),
      text,
      addresses: extractAddresses(text),
      domains: extractInstructionHosts(text),
    };
    this.records.set(record.sourceRef, record);
    return record;
  }

  get(sourceRef: string): SourceRecord | undefined {
    return this.records.get(sourceRef);
  }

  /** Every place `address` appears in this one record. */
  matchesIn(record: SourceRecord, address: string): SourceMatch[] {
    switch (record.kind) {
      case 'address-book':
        return record.entries
          .filter((e) => e.address === address)
          .map((e) => ({ sourceRef: record.sourceRef, class: 'address-book', detail: e.label }));
      case 'user-instruction':
        return record.addresses.includes(address as Address)
          ? [{ sourceRef: record.sourceRef, class: 'user-instruction', detail: "the user's own instruction" }]
          : [];
      case 'fetch': {
        const out: SourceMatch[] = [];
        if (record.payment && record.payment.payTo === address) {
          out.push({
            sourceRef: record.sourceRef,
            class: record.payment.sameDomain ? 'payto-402' : 'other-domain',
            detail: record.payment.sameDomain
              ? `${record.domain} 402 response`
              : `402 response after redirect ${record.domain} → ${record.finalDomain}`,
            domain: record.domain,
            payment: record.payment,
          });
        }
        if (record.contentAddresses.includes(address as Address)) {
          out.push({ sourceRef: record.sourceRef, class: record.contentClass, detail: record.finalDomain, domain: record.finalDomain });
        }
        return out;
      }
    }
  }

  /** Every address the record knows about (used for lookalike detection). */
  addressesIn(record: SourceRecord): Address[] {
    switch (record.kind) {
      case 'address-book':
        return record.entries.map((e) => e.address);
      case 'user-instruction':
        return record.addresses;
      case 'fetch':
        return record.payment ? [record.payment.payTo, ...record.contentAddresses] : record.contentAddresses;
    }
  }

  /** The user instruction that mentions `host` (or a parent domain of it), if any. */
  trustingInstruction(host: string): InstructionRecord | undefined {
    for (const r of this.records.values()) {
      if (r.kind === 'user-instruction' && r.domains.some((d) => hostMatches(host, d))) return r;
    }
    return undefined;
  }

  /** Every place `address` appears across all records. */
  allMatches(address: string): SourceMatch[] {
    return [...this.records.values()].flatMap((r) => this.matchesIn(r, address));
  }
}
