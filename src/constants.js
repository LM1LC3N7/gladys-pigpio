// -----------------------------------------------------------------------------
// Fixed values: the pigpio socket interface (pigpiod, port 8888), the limits
// of this integration, its timings and its keys.
// -----------------------------------------------------------------------------

export const DEVICE_TYPE = 'pigpio';

/** pigpiod socket port (pigpiod -p, default 8888). */
export const DEFAULT_PORT = 8888;

/**
 * The GPIO a user may list: the user GPIO of the 40-pin header (BCM numbers
 * 2 to 27). 0 and 1 hold the HAT EEPROM bus, 28 and up are not on the header.
 */
export const GPIO = Object.freeze({ min: 2, max: 27 });

export const ACTIONS = Object.freeze({ TEST: 'test_connection' });

/** Full readings (inputs and outputs), in seconds (manifest `poll_interval`). */
export const POLL = Object.freeze({ min: 5, max: 3600, default: 30 });

/** Length of a pulse, in ms (manifest `pulse_ms`). */
export const PULSE = Object.freeze({ min: 100, max: 10_000, default: 500 });

export const LIMITS = Object.freeze({
  /** Bytes received for one request (an answer is 16 bytes, no extension used). */
  answerBytes: 16,
  /** Commands waiting (offs never counted: never refused). */
  queue: 8,
  /** Offs kept in /data. */
  offs: 64,
  statesPerMinute: 300,
  status: 1000,
  storeBytes: 64 * 1024,
});

export const TIMINGS = Object.freeze({
  connectTimeout: 1500,
  answerTimeout: 1500,
  /** A press: the core waits 5 s, the answer goes within this. */
  commandBudget: 3300,
  /** An off is tried again within this, then owed (memory and /data). */
  offBudget: 250,
  /** The own timer of an owed off: then every minute, without end. */
  offRetry: [1000, 2000, 5000, 10_000, 30_000, 60_000],
  /** An "on" written before an off: the off waits its answer this long, then goes again. */
  inflightWait: 1500,
  /** An "on" that never answered may land after the off: read again then (written again if contradicted). */
  offFollowUps: [5000, 20_000, 60_000],
  /** Leaving: the offs still due are sent within this (real time). */
  stopWindow: 2000,
  closeWait: 300,
  /** pigpiod sends an "alive" report every minute without events: silent longer = dead. */
  notifyIdle: 150_000,
  /** Two publications of the same input at least this apart (the last level always goes). */
  publishGap: 250,
  storeTimeout: 2000,
  dataRetry: 10_000,
  configRetry: [5000, 15_000, 30_000, 60_000],
  /** The test button reads at most once in this. */
  testGap: 5000,
});

/** Feature keys (forever: Gladys keys devices and history on them). */
export const featureKey = (kind, gpio) => `${kind}-${gpio}`;
export const FEATURE_RE = /^(input|switch|pwm|level|pulse|release)-(\d{1,2})$/;
