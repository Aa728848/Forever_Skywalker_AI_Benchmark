export type AttemptOutcome = 'succeeded' | 'tool_error' | 'guard_denied' | 'unknown';
export type RunState = 'booked' | 'completed' | 'blocked' | 'released' | 'denied';
export type RunRelease = 'hand_back' | 'failed' | 'dropped' | 'dispatch_failed';

export type LedgerEvent =
  | { readonly type: 'dispatch'; readonly seq: number; readonly at: number; readonly callId: string; readonly brief: string; readonly run: string; readonly idem: string; readonly body: string }
  | { readonly type: 'result'; readonly seq: number; readonly at: number; readonly callId: string; readonly outcome: 'succeeded' | 'tool_error' | 'guard_denied' }
  | { readonly type: 'report'; readonly seq: number; readonly at: number; readonly brief: string; readonly run: string; readonly idem: string; readonly status: string };

export interface LedgerAttempt { readonly callId: string; readonly seq: number; readonly outcome: AttemptOutcome }
export interface AttemptTotals { readonly total: number; readonly succeeded: number; readonly unknown: number; readonly toolError: number; readonly guardDenied: number }
export interface ReleasedEntry { readonly state: RunState; readonly release?: RunRelease; readonly seq: number; readonly at: number }
export interface LedgerRun {
  readonly ns: string;
  readonly brief: string;
  readonly run: string;
  readonly idem: string;
  readonly body: string;
  readonly seq: number;
  readonly state: RunState;
  readonly release?: RunRelease;
  readonly createdByCallId: string;
  readonly attempts: readonly LedgerAttempt[];
  readonly totals: AttemptTotals;
  readonly report?: { readonly status: string; readonly seq: number; readonly at: number };
  readonly releasedHistory: readonly ReleasedEntry[];
}
export interface BriefState { readonly brief: string; readonly state: 'occupied' | 'closed' | 'free'; readonly latestRun: string; readonly runs: number }
export interface LedgerCounters { readonly duplicates: number; readonly briefBusy: number; readonly orphanReports: number; readonly evictedPending: number }
export interface LedgerSnapshot {
  readonly lastSeq: number;
  readonly runs: Readonly<Record<string, LedgerRun>>;
  readonly briefs: Readonly<Record<string, BriefState>>;
  readonly pending: Readonly<Record<string, string>>;
  readonly counters: LedgerCounters;
}

export const MAX_ATTEMPTS_SHOWN = 8;
export const MAX_RELEASED_HISTORY = 4;
export const MAX_PENDING = 512;

/** 命名空间键：工作项、运行与幂等键共同确定一次运行。 */
export function namespaceKey(brief: string, run: string, idem: string): string {
  return JSON.stringify([brief, run, idem]);
}
