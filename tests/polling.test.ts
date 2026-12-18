import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUTO_REFRESH_INTERVAL_MS,
  createPollingState,
  setPollingPaused,
} from "../src/utils/polling.ts";

test("auto refresh interval is fixed at 10 seconds", () => {
  assert.equal(AUTO_REFRESH_INTERVAL_MS, 10_000);
});

test("createPollingState defaults to running and accepts paused", () => {
  assert.deepEqual(createPollingState(), { paused: false });
  assert.deepEqual(createPollingState({ paused: true }), { paused: true });
});

test("setPollingPaused toggles pause state and keeps identity when unchanged", () => {
  const running = createPollingState();
  const paused = setPollingPaused(running, true);
  assert.equal(paused.paused, true);
  assert.equal(setPollingPaused(paused, true), paused);
  const resumed = setPollingPaused(paused, false);
  assert.equal(resumed.paused, false);
  assert.equal(setPollingPaused(resumed, false), resumed);
});
