export const AUTO_REFRESH_INTERVAL_MS = 10_000;

export interface PollingState {
  paused: boolean;
}

export function createPollingState(initial: Partial<PollingState> = {}): PollingState {
  return { paused: initial.paused ?? false };
}

export function setPollingPaused(state: PollingState, paused: boolean): PollingState {
  if (state.paused === paused) return state;
  return { paused };
}
