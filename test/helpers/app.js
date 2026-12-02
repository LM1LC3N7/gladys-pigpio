// -----------------------------------------------------------------------------
// PigpioApp with the SDK's fake Gladys, the exact handlers of the container
// (src/handlers.js), a fake pigpiod on a real loopback TCP socket, a
// memory store and a virtual clock: the timers only fire when the test
// advances the clock, and the monotonic clock moves 1 µs at each read (a
// decision that reads it twice is caught). Every wait is bounded: a test
// fails, never hangs.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { PigpioApp } from '../../src/app.js';
import { parseHost } from '../../src/config.js';
import { registerHandlers } from '../../src/handlers.js';
import { MemoryStore } from '../../src/store.js';
import { startFakePigpio } from './fakePigpio.js';
import { createFakeClock } from './fakeTimers.js';

export const SELECTOR = 'pigpio';
export const NOW = 1_800_000_000_000;
export const D = (host) => `ext:${SELECTOR}:pigpio:${parseHost(host).id}`;
export const F = (host, key) => `${D(host)}:${key}`;

/** Waits (real time, bounded) until `condition()` holds; the I/O is real. */
export async function until(condition, ms = 3000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`condition not met in ${ms} ms: ${condition}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/**
 * A port that refuses (ECONNREFUSED) for sure: port 1 is privileged, no test
 * can listen on it (a port closed after listen(0) could be taken again by
 * another test file running at the same time).
 */
export const DEAD_PORT = 1;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A promise that rejects after `ms` (real time): no test waits without end. */
export function within(promise, ms = 5000, what = 'promise') {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} not settled in ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** A logger that keeps every line. */
export function memoryLogger() {
  const lines = [];
  const logger = Object.fromEntries(
    ['debug', 'info', 'warn', 'error'].map((level) => [
      level,
      (...args) => lines.push(`${level} ${args.map((a) => a?.message ?? a).join(' ')}`),
    ]),
  );
  return { logger, lines };
}

export async function setup(
  t,
  {
    fake: given,
    config = {},
    store,
    devices = [],
    start = true,
    timings = {},
    connect,
    boot = true,
  } = {},
) {
  const fake = given ?? (await startFakePigpio());
  let app;
  // The app stops first (an off under way still reaches pigpiod).
  t.after(async () => {
    await app?.stop();
    await fake.close();
  });
  const fullConfig = {
    host: fake.host,
    inputs: '17',
    switch_outputs: '22',
    pulse_outputs: '23',
    pwm_outputs: '18',
    allow_outputs: true,
    pulse_ms: 500,
    poll_interval: 30,
    ...config,
  };
  const gladys = createFakeGladys({ selector: SELECTOR, config: fullConfig, devices });
  const { clock, timers, advance, pending } = createFakeClock(NOW);
  let drift = 0;
  const { logger, lines } = memoryLogger();
  const kept = store ?? new MemoryStore(undefined, { now: () => clock.now });
  app = new PigpioApp({
    gladys,
    logger,
    store: kept,
    timers,
    now: () => clock.now,
    monotonic: () => clock.now + (drift += 0.001),
    timings,
    ...(connect ? { connect } : {}),
  });
  registerHandlers(gladys, app, logger, timers);
  if (boot) await within(app.boot(), 5000, 'boot');
  if (start) {
    await within(gladys.connect(), 5000, 'connect');
    await until(() => app.config);
  }
  /** Runs the due timers, then waits (real time) for the I/O they started. */
  const step = async (ms = 0) => {
    await advance(ms);
    await sleep(5);
  };
  /** Moves the virtual clock step by step until `condition()` holds. */
  const advanceUntil = async (condition, { ms = 600_000, every = 100 } = {}) => {
    for (let spent = 0; spent <= ms; spent += every) {
      if (condition()) return;
      await advance(every);
      await sleep(2);
    }
    if (!condition()) throw new Error(`condition not met in ${ms} virtual ms: ${condition}`);
  };
  /** The first reading done. */
  const ready = async () => {
    await step(0);
    await until(() => app.info?.revision !== undefined && !app.reading, 3000);
  };
  return {
    gladys,
    app,
    fake,
    lines,
    store: kept,
    clock,
    advance,
    pending,
    step,
    advanceUntil,
    ready,
  };
}

/** Creates every discovered device in the fake Gladys, then reads again. */
export async function createAll(gladys) {
  await until(() => gladys.fake.discoveredDevices.length > 0);
  for (const device of gladys.fake.discoveredDevices) {
    await gladys.fake.deviceCreated(device);
  }
}

/** A setValue through the fake Gladys (the handler of the container): the ack. */
export function press(gladys, host, key, value = 1) {
  const feature = { external_id: F(host, key) };
  const device = gladys.fake.devices.find((d) => d.external_id === D(host)) ?? {
    external_id: D(host),
  };
  return within(gladys.fake.setValue(device, feature, value), 8000, 'ack');
}
