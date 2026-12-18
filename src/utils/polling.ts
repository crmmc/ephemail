export const POLL_BASE_DELAY_MS = 5000;
export const POLL_MAX_DELAY_MS = 60000;

export type PollOutcome = "empty" | "error" | "new" | "manual";

export interface PollingState {
  emptyPolls: number;
  paused: boolean;
}

export function createPollingState(initial: Partial<PollingState> = {}): PollingState {
  return {
    emptyPolls: Math.max(0, Math.floor(initial.emptyPolls ?? 0)),
    paused: initial.paused ?? false,
  };
}

export function pollingDelayMs(state: PollingState): number {
  const emptyPolls = Math.max(0, state.emptyPolls);
  return Math.min(POLL_BASE_DELAY_MS * 2 ** emptyPolls, POLL_MAX_DELAY_MS);
}

export function recordPollOutcome(state: PollingState, outcome: PollOutcome): PollingState {
  if (outcome === "empty" || outcome === "error") {
    return { ...state, emptyPolls: state.emptyPolls + 1 };
  }
  return { ...state, emptyPolls: 0 };
}

export function setPollingPaused(state: PollingState, paused: boolean): PollingState {
  if (state.paused === paused) return state;
  return { ...state, paused };
}
