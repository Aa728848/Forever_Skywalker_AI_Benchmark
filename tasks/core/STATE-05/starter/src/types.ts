export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled';
export type TerminalStatus = Exclude<RunStatus, 'running'>;
export type Checkpoint = 'events-written' | 'state-written';

export interface RunEvent {
  readonly runId: string;
  readonly sequence: number;
  readonly type: string;
  readonly payload: unknown;
  readonly status?: TerminalStatus;
}
export interface RunState { readonly runId: string; readonly status: RunStatus; readonly stableSequence: number }
export interface AppendOptions { readonly debounced?: boolean; readonly status?: TerminalStatus }
export interface LedgerOptions {
  readonly retainTerminal?: number;
  readonly onCheckpoint?: (point: Checkpoint, runId: string) => void;
}
export interface LedgerStats { readonly writes: number; readonly memoryRuns: number }

export const EVENTS_FILE = 'events.jsonl';
export const STATE_FILE = 'run_state.json';
export const runDirectoryName = (runId: string): string => encodeURIComponent(runId);
