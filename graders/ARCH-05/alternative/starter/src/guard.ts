import { namespaceKey, type LedgerRun, type LedgerSnapshot } from './events.ts';

export type GuardCode = 'MANDATE_DUPLICATE' | 'BRIEF_BUSY' | 'LEDGER_FULL' | 'RESERVED';
export interface GuardRequest { readonly issuer: string; readonly callId: string; readonly brief: string; readonly run: string; readonly idem: string }
export interface GuardDecision { readonly allow: boolean; readonly code?: GuardCode }
export interface GuardOptions { readonly maxRuns?: number; readonly maxBriefs?: number; readonly reservationTtlMs?: number; readonly maxReservations?: number; readonly now?: () => number }

/** 预约表按签发方分桶；容量按“本次调用之前”的水位计算。 */
export class DispatchGuard {
  readonly #limits: { runs: number; briefs: number; ttl: number; reservations: number };
  readonly #clock: () => number;
  readonly #byIssuer = new Map<string, Map<string, { callId: string; at: number; order: number }>>();
  #order = 0;

  constructor(options: GuardOptions = {}) {
    const read = (value: number | undefined, fallback: number) => {
      const result = value ?? fallback;
      if (!Number.isSafeInteger(result) || result <= 0) throw new RangeError('guard limits must be positive safe integers');
      return result;
    };
    this.#limits = { runs: read(options.maxRuns, 256), briefs: read(options.maxBriefs, 64), ttl: read(options.reservationTtlMs, 60_000), reservations: read(options.maxReservations, 1024) };
    this.#clock = options.now ?? (() => Date.now());
  }

  #expire(now: number): number {
    let size = 0;
    for (const [issuer, table] of this.#byIssuer) {
      for (const [ns, entry] of table) if (now - entry.at >= this.#limits.ttl) table.delete(ns);
      if (table.size === 0) this.#byIssuer.delete(issuer); else size += table.size;
    }
    return size;
  }

  check(snapshot: LedgerSnapshot, request: GuardRequest): GuardDecision {
    if (![request.issuer, request.callId, request.brief, request.run, request.idem].every(value => typeof value === 'string' && value.length > 0)) throw new TypeError('invalid guard request');
    const now = this.#clock();
    this.#expire(now);
    const ns = namespaceKey(request.brief, request.run, request.idem);
    const held = this.#byIssuer.get(request.issuer)?.get(ns);
    if (held && held.callId !== request.callId) return { allow: false, code: 'RESERVED' };
    let runs = 0;
    const briefs = new Set<string>();
    let busy = false;
    let duplicate = false;
    for (const run of Object.values(snapshot.runs) as LedgerRun[]) {
      if (run.ns === ns && run.state !== 'denied' && run.createdByCallId !== request.callId) duplicate = true;
      if (run.ns === ns && run.createdByCallId === request.callId) continue;
      runs++;
      briefs.add(run.brief);
      if (run.brief === request.brief && run.ns !== ns && (run.state === 'booked' || run.state === 'blocked')) busy = true;
    }
    if (duplicate) return { allow: false, code: 'MANDATE_DUPLICATE' };
    if (busy) return { allow: false, code: 'BRIEF_BUSY' };
    if (runs >= this.#limits.runs || (!briefs.has(request.brief) && briefs.size >= this.#limits.briefs)) return { allow: false, code: 'LEDGER_FULL' };
    let table = this.#byIssuer.get(request.issuer);
    if (!table) this.#byIssuer.set(request.issuer, table = new Map());
    table.set(ns, { callId: request.callId, at: now, order: ++this.#order });
    let size = [...this.#byIssuer.values()].reduce((sum, item) => sum + item.size, 0);
    while (size > this.#limits.reservations) {
      let oldest: { issuer: string; ns: string; order: number } | undefined;
      for (const [issuer, items] of this.#byIssuer) for (const [key, entry] of items) if (!oldest || entry.order < oldest.order) oldest = { issuer, ns: key, order: entry.order };
      this.#byIssuer.get(oldest!.issuer)!.delete(oldest!.ns);
      size--;
    }
    return { allow: true };
  }

  reservations(): number { return this.#expire(this.#clock()); }
}
