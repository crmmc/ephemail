import assert from "node:assert/strict";
import { test } from "node:test";
import {
  POLL_BASE_DELAY_MS,
  POLL_MAX_DELAY_MS,
  createPollingState,
  pollingDelayMs,
  recordPollOutcome,
  setPollingPaused,
} from "../src/utils/polling.ts";

test("pollingDelayMs doubles from the base delay and caps at 60 seconds", () => {
  assert.equal(POLL_BASE_DELAY_MS, 5000);
  assert.equal(POLL_MAX_DELAY_MS, 60000);
  assert.equal(pollingDelayMs(createPollingState()), 5000);
  assert.equal(pollingDelayMs(createPollingState({ emptyPolls: 1 })), 10000);
  assert.equal(pollingDelayMs(createPollingState({ emptyPolls: 2 })), 20000);
  assert.equal(pollingDelayMs(createPollingState({ emptyPolls: 3 })), 40000);
  assert.equal(pollingDelayMs(createPollingState({ emptyPolls: 4 })), 60000);
  assert.equal(pollingDelayMs(createPollingState({ emptyPolls: 10 })), 60000);
});

test("pollingDelayMs treats negative emptyPolls as zero", () => {
  assert.equal(pollingDelayMs(createPollingState({ emptyPolls: -3 })), 5000);
});

test("empty results accumulate emptyPolls and slow down the delay", () => {
  let state = createPollingState();
  state = recordPollOutcome(state, "empty");
  assert.equal(state.emptyPolls, 1);
  assert.equal(pollingDelayMs(state), 10000);
  state = recordPollOutcome(state, "empty");
  assert.equal(state.emptyPolls, 2);
  assert.equal(pollingDelayMs(state), 20000);
  state = recordPollOutcome(state, "empty");
  state = recordPollOutcome(state, "empty");
  assert.equal(state.emptyPolls, 4);
  assert.equal(pollingDelayMs(state), 60000);
});

test("request errors also accumulate emptyPolls", () => {
  let state = createPollingState();
  state = recordPollOutcome(state, "error");
  assert.equal(state.emptyPolls, 1);
  state = recordPollOutcome(state, "error");
  assert.equal(state.emptyPolls, 2);
  assert.equal(pollingDelayMs(state), 20000);
});

test("new mail resets backoff to the base delay", () => {
  let state = createPollingState({ emptyPolls: 4 });
  assert.equal(pollingDelayMs(state), 60000);
  state = recordPollOutcome(state, "new");
  assert.equal(state.emptyPolls, 0);
  assert.equal(pollingDelayMs(state), 5000);
});

test("manual refresh resets backoff to the base delay", () => {
  let state = createPollingState({ emptyPolls: 3 });
  state = recordPollOutcome(state, "manual");
  assert.equal(state.emptyPolls, 0);
  assert.equal(pollingDelayMs(state), 5000);
});

test("hidden pause toggles paused without losing accumulated backoff", () => {
  const polling = createPollingState({ emptyPolls: 2 });
  const hidden = setPollingPaused(polling, true);
  assert.equal(hidden.paused, true);
  assert.equal(hidden.emptyPolls, 2);
  assert.equal(pollingDelayMs(hidden), 20000);

  const visible = setPollingPaused(hidden, false);
  assert.equal(visible.paused, false);
  assert.equal(visible.emptyPolls, 2);
  assert.equal(pollingDelayMs(visible), 20000);

  assert.equal(setPollingPaused(visible, false), visible);
});
