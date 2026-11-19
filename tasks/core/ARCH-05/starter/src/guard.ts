import { namespaceKey, type LedgerSnapshot } from './events.ts';

export type GuardCode = 'MANDATE_DUPLICATE' | 'BRIEF_BUSY' | 'LEDGER_FULL' | 'RESERVED';
export interface GuardRequest { readonly issuer: string; readonly callId: string; readonly brief: string; readonly run: string; readonly idem: string }
export interface GuardDecision { readonly allow: boolean; readonly code?: GuardCode }
export interface GuardOptions {
  readonly maxRuns?: number;
  readonly maxBriefs?: number;
  readonly reservationTtlMs?: number;
  readonly maxReservations?: number;
  readonly now?: () => number;
}

export class DispatchGuard {
  readonly #maxRuns: number;
  readonly #maxBriefs: number;
  readonly #ttl: number;
  readonly #maxReservations: number;
  readonly #now: () => number;
  readonly #reservations = new Map<string, { callId: string; at: number }>();

  constructor(options: GuardOptions = {}) {
    this.#maxRuns = options.maxRuns ?? 256;
    this.#maxBriefs = options.maxBriefs ?? 64;
    this.#ttl = options.reservationTtlMs ?? 60_000;
    this.#maxReservations = options.maxReservations ?? 1024;
    this.#now = options.now ?? Date.now;
  }

  check(snapshot: LedgerSnapshot, request: GuardRequest): GuardDecision {
    const now = this.#now();
    const ns = namespaceKey(request.brief, request.run, request.idem);
    const reserved = this.#reservations.get(ns);
    if (reserved !== undefined && now - reserved.at < this.#ttl) return { allow: false, code: 'RESERVED' };
    const existing = snapshot.runs[ns];
    if (existing !== undefined && existing.state !== 'denied' && existing.createdByCallId !== request.callId) {
      return { allow: false, code: 'MANDATE_DUPLICATE' };
    }
    const runs = Object.values(snapshot.runs);
    if (runs.some(run => run.brief === request.brief && run.ns !== ns && (run.state === 'booked' || run.state === 'blocked'))) {
      return { allow: false, code: 'BRIEF_BUSY' };
    }
    const briefs = new Set(runs.map(run => run.brief));
    if (runs.length >= this.#maxRuns || (!briefs.has(request.brief) && briefs.size >= this.#maxBriefs)) return { allow: false, code: 'LEDGER_FULL' };
    this.#reservations.set(ns, { callId: request.callId, at: now });
    if (this.#reservations.size > this.#maxReservations) this.#reservations.delete(this.#reservations.keys().next().value as string);
    return { allow: true };
  }

  reservations(): number {
    const now = this.#now();
    return [...this.#reservations.values()].filter(entry => now - entry.at < this.#ttl).length;
  }
}
