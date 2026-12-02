// -----------------------------------------------------------------------------
// The Raspberry Pi -> one Gladys device (pure).
//
// External ids (forever): `ext:<selector>:pigpio:<address>` for the device,
// the address as configured with its dots and colon turned into dashes
// (192.168.1.50 -> 192-168-1-50, pi.lan:8889 -> pi-lan-8889). pigpiod gives
// no serial number: the address is the identity, checked against the
// hardware revision (HWVER) seen when the device was created. Features, by
// BCM GPIO number:
//   - `input-<g>`: input/binary, READ ONLY (the level, 1 = high);
//   - `switch-<g>`: switch/binary (1 = active level; off by default);
//   - `pwm-<g>`: switch/dimmer 0-100 % (0 = off; off by default);
//   - `level-<g>`: input/binary, READ ONLY, the state of a pulse output;
//   - `pulse-<g>`: button/push, active for the pulse length then off (a gate,
//     a garage door: never a switch; off by default);
//   - `release-<g>`: button/push, brings the pulse output off now (never
//     blocked).
// Device params `address`, `active_low` and `outputs` (`22:switch,23:pulse`)
// let an off go out even before the configuration is read, or when it has no
// usable address.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as TY,
} from '@gladysassistant/integration-sdk';
import { DEVICE_TYPE, FEATURE_RE, featureKey } from './constants.js';
import { T } from './i18n.js';
import { revisionText } from './protocol.js';

const READ_ONLY = {
  category: C.INPUT,
  type: TY.INPUT.BINARY,
  min: 0,
  max: 1,
  read_only: true,
  has_feedback: true,
  keep_history: true,
};
const SWITCH = {
  category: C.SWITCH,
  type: TY.SWITCH.BINARY,
  min: 0,
  max: 1,
  read_only: false,
  has_feedback: true,
  keep_history: true,
};
const DIMMER = {
  category: C.SWITCH,
  type: TY.SWITCH.DIMMER,
  min: 0,
  max: 100,
  read_only: false,
  has_feedback: true,
  keep_history: true,
};
const BUTTON = {
  category: C.BUTTON,
  type: TY.BUTTON.PUSH,
  min: 0,
  max: 1,
  read_only: false,
  has_feedback: false,
  keep_history: false,
};

const FEATURES = {
  input: [['input', READ_ONLY]],
  switch: [['switch', SWITCH]],
  pwm: [['pwm', DIMMER]],
  pulse: [
    ['level', READ_ONLY],
    ['pulse', BUTTON],
    ['release', BUTTON],
  ],
};
const ROLE_OF = {
  input: 'input',
  switch: 'switch',
  pwm: 'pwm',
  level: 'pulse',
  pulse: 'pulse',
  release: 'pulse',
};

/** The feature id -> { hostId, kind, gpio }, or undefined. */
export function parseFeatureId(gladys, externalId) {
  if (typeof externalId !== 'string') return undefined;
  const prefix = gladys.externalId(`${DEVICE_TYPE}:`);
  if (!externalId.startsWith(prefix)) return undefined;
  const match = /^([a-z0-9-]{1,270}):([a-z0-9-]{1,20})$/.exec(externalId.slice(prefix.length));
  if (!match) return undefined;
  const feature = FEATURE_RE.exec(match[2]);
  if (!feature) return undefined;
  return { hostId: match[1], kind: feature[1], gpio: Number(feature[2]) };
}

export const deviceId = (gladys, hostId) => gladys.externalIds(DEVICE_TYPE, hostId).device;

const param = (device, name) => {
  const found = (device?.params ?? []).find((p) => p.name === name);
  return typeof found?.value === 'string' ? found.value : undefined;
};

/** The hardware revision a created device was made from, or undefined. */
export const createdRevision = (device) => param(device, 'hw_revision');

/**
 * The address, the active-low GPIO and the outputs (GPIO -> role, undefined
 * when the param is absent: the features of the device then say it) a created
 * device was made with.
 */
export function deviceOutputs(device) {
  const activeLow = (param(device, 'active_low') ?? '')
    .split(',')
    .map((s) => (/^\d{1,2}$/.test(s.trim()) ? Number(s.trim()) : undefined))
    .filter((n) => n !== undefined);
  const text = param(device, 'outputs');
  let outputs;
  if (text !== undefined) {
    outputs = new Map();
    for (const part of text.split(',')) {
      const match = /^(\d{1,2}):(switch|pulse|pwm)$/.exec(part.trim());
      if (match) outputs.set(Number(match[1]), match[2]);
    }
  }
  return { address: param(device, 'address'), activeLow, outputs };
}

/**
 * The Gladys device. `config`: the normalized configuration; `info`: the
 * last reading ({ revision, version }); `existing`: the device as Gladys has
 * it (a GPIO no longer listed keeps its features, refused when used).
 */
export function buildDevice(gladys, config, info, existing) {
  const { host } = config;
  const ids = gladys.externalIds(DEVICE_TYPE, host.id);
  const lang = config.language === 'en' ? 'en' : 'fr';
  const roles = new Map();
  for (const g of config.inputs) roles.set(g, 'input');
  for (const [g, out] of config.outputs) roles.set(g, out.kind);
  const keys = new Set();
  const features = [];
  const add = (role, gpio) => {
    for (const [kind, base] of FEATURES[role]) {
      const key = featureKey(kind, gpio);
      if (keys.has(key)) continue;
      keys.add(key);
      features.push({ ...base, name: T[kind][lang](gpio), external_id: ids.feature(key) });
    }
  };
  for (const [gpio, role] of [...roles].sort((a, b) => a[0] - b[0])) add(role, gpio);
  for (const feature of existing?.features ?? []) {
    const parsed = parseFeatureId(gladys, feature.external_id);
    if (parsed?.hostId !== host.id) continue;
    add(ROLE_OF[parsed.kind], parsed.gpio);
  }
  const activeLow = [...config.outputs]
    .filter(([, out]) => out.activeLow)
    .map(([g]) => g)
    .sort((a, b) => a - b);
  return {
    name: existing?.name ?? T.device[lang](host.key),
    external_id: ids.device,
    features,
    params: [
      { name: 'address', value: host.key },
      { name: 'hw_revision', value: revisionText(info.revision) },
      { name: 'pigpio_version', value: String(info.version ?? '') },
      { name: 'active_low', value: activeLow.join(',') },
      {
        name: 'outputs',
        value: [...config.outputs]
          .sort((a, b) => a[0] - b[0])
          .map(([g, out]) => `${g}:${out.kind}`)
          .join(','),
      },
    ],
  };
}
