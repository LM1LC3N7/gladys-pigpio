// -----------------------------------------------------------------------------
// The configuration, normalized: every value bounded, the address checked,
// every GPIO listed at most once. A GPIO that is not listed is never written,
// never even turned off. DEFAULT_CONFIG mirrors the manifest defaults
// (test/manifest.test.js).
// -----------------------------------------------------------------------------

import { isIP } from 'node:net';
import { DEFAULT_PORT, GPIO, POLL, PULSE } from './constants.js';

export const DEFAULT_CONFIG = Object.freeze({
  poll_interval: POLL.default,
  allow_outputs: false,
  pulse_ms: PULSE.default,
  language: 'fr',
});

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/** 0.x ("this network"), multicast, reserved, broadcast: never a Raspberry Pi. */
function unusableIpv4(address) {
  const first = Number(address.split('.')[0]);
  return first === 0 || first >= 224;
}

/**
 * "192.168.1.50", "192.168.1.50:8888" or "pi.lan" -> { address, port, key, id }.
 * `id`: the part of the external ids (no dot, no colon). undefined when it is
 * not a usable address.
 */
export function parseHost(text) {
  if (typeof text !== 'string') return undefined;
  const value = text.trim();
  if (!value || value.length > 260 || CONTROL.test(value) || /[\s/@?#\\[\]]/.test(value)) {
    return undefined;
  }
  const match = /^([^:]+)(?::(\d{1,5}))?$/.exec(value);
  if (!match) return undefined;
  const address = match[1].toLowerCase();
  const port = match[2] === undefined ? DEFAULT_PORT : Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  if (isIP(address) === 4) {
    if (unusableIpv4(address)) return undefined;
  } else if (/^[\d.]+$/.test(address) || !HOSTNAME.test(address)) {
    return undefined;
  }
  const key = port === DEFAULT_PORT ? address : `${address}:${port}`;
  const id = key.replace(/[.:]/g, '-');
  return { address, port, key, id };
}

/** "17, 27 22" -> { list: [17, 27, 22], invalid } (BCM numbers 2-27, strict digits). */
export function parseGpioList(text) {
  const list = [];
  let invalid = 0;
  if (typeof text !== 'string' && typeof text !== 'number') return { list, invalid };
  for (const part of String(text).split(/[\s,;]+/)) {
    if (!part) continue;
    const n = /^\d{1,2}$/.test(part) ? Number(part) : NaN;
    if (!Number.isInteger(n) || n < GPIO.min || n > GPIO.max) {
      invalid += 1;
      continue;
    }
    if (!list.includes(n)) list.push(n);
  }
  return { list, invalid };
}

const boundedInt = (value, { min, max, default: fallback }) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
};

const bool = (value) => value === true || value === 'true' || value === 1 || value === '1';

/**
 * -> { host, inputs: [gpio], outputs: Map(gpio -> { kind, activeLow }),
 *      invalid (count: the text is never shown back), allowOutputs, pulseMs,
 *      pollMs, language, problem }
 * kind: 'switch' | 'pulse' | 'pwm'. `problem`: a key of i18n (a configuration
 * that cannot run), or undefined.
 */
export function normalizeConfig(raw = {}) {
  const config = raw ?? {};
  let invalid = 0;
  const lists = {};
  for (const key of ['inputs', 'switch_outputs', 'pulse_outputs', 'pwm_outputs', 'active_low']) {
    const parsed = parseGpioList(config[key]);
    lists[key] = parsed.list;
    invalid += parsed.invalid;
  }
  const seen = new Set();
  let twice = false;
  const take = (list) =>
    list.filter((g) => {
      if (seen.has(g)) {
        twice = true;
        return false;
      }
      seen.add(g);
      return true;
    });
  const inputs = take(lists.inputs);
  const outputs = new Map();
  for (const [key, kind] of [
    ['switch_outputs', 'switch'],
    ['pulse_outputs', 'pulse'],
    ['pwm_outputs', 'pwm'],
  ]) {
    for (const gpio of take(lists[key])) {
      outputs.set(gpio, { kind, activeLow: lists.active_low.includes(gpio) });
    }
  }
  // "Active low" on a GPIO that is not an output means nothing: counted invalid.
  invalid += lists.active_low.filter((g) => !outputs.has(g)).length;
  const host = parseHost(config.host);
  let problem;
  if (!host)
    problem = typeof config.host === 'string' && config.host.trim() ? 'hostInvalid' : 'noHost';
  else if (twice) problem = 'gpioTwice';
  else if (!inputs.length && !outputs.size) problem = 'noGpio';
  return {
    host,
    inputs,
    outputs,
    invalid,
    allowOutputs: bool(config.allow_outputs),
    pulseMs: boundedInt(config.pulse_ms, PULSE),
    pollMs: boundedInt(config.poll_interval, POLL) * 1000,
    language: config.language === 'en' ? 'en' : 'fr',
    problem,
  };
}
