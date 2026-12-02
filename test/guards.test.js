// The guards of review r1: an off never refused by a bad address, offs owed
// following the configuration, an "on" arriving late, every guard of an "on"
// right before its bytes (each test kills a mutant of scripts/mutants.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createAll, press, setup, sleep, until, within } from './helpers/app.js';
import { parseHost } from '../src/config.js';
import { CMD } from '../src/protocol.js';
import { MemoryStore, offKey } from '../src/store.js';

async function ready(t, options) {
  const s = await setup(t, options);
  await s.ready();
  await createAll(s.gladys);
  return s;
}

/** The configuration of the helper (raw, as Gladys keeps it). */
const raw = (s, extra = {}) => ({
  host: s.fake.host,
  inputs: '17',
  switch_outputs: '22',
  pulse_outputs: '23',
  pwm_outputs: '18',
  allow_outputs: true,
  pulse_ms: 500,
  poll_interval: 30,
  ...extra,
});

/** pigpiod holds its answer to `cmd` until `release()`. */
function hold(s, cmd) {
  const held = { seen: false };
  s.fake.hook = (c, p1, p2, socket) => {
    if (c !== cmd || held.seen) return undefined;
    held.seen = true;
    held.release = (res) => {
      const out = Buffer.alloc(16);
      out.writeUInt32LE(c, 0);
      out.writeUInt32LE(p1, 4);
      out.writeUInt32LE(p2, 8);
      out.writeInt32LE(res ?? s.fake.answer(c, p1, p2), 12);
      if (!socket.destroyed) socket.write(out);
    };
    return 'silent';
  };
  return held;
}

/** An off of `gpio` lost on the way: owed. */
async function owe(s, key) {
  s.fake.hook = (cmd, p1, p2) => (cmd === CMD.WRITE && p2 === 0 ? 'close' : undefined);
  const ack = await press(s.gladys, s.fake.host, key, key.startsWith('release') ? 1 : 0);
  assert.equal(ack.success, true, ack.error);
  s.fake.hook = undefined;
}

test('B1: an off goes from the device params when the address saved is invalid or empty', async (t) => {
  const s = await ready(t);
  for (const host of ['bad host!', '']) {
    s.fake.levels.set(22, 1);
    await s.app.start(raw(s, { host }));
    assert.ok(s.app.config.problem);
    const ack = await press(s.gladys, s.fake.host, 'switch-22', 0);
    assert.equal(ack.success, true, ack.error);
    assert.equal(s.fake.levels.get(22), 0, host);
  }
  // The device params say the role of each output: anything else refused.
  for (const [key, value] of [
    ['switch-23', 0],
    ['release-22', 1],
    ['pwm-22', 0],
  ]) {
    const ack = await press(s.gladys, s.fake.host, key, value);
    assert.match(ack.error, /plus listée/, key);
  }
  assert.ok(!s.fake.writes.some((w) => w.gpio === 23));
});

test('an off with the configuration read: refused for a GPIO listed with another role', async (t) => {
  const s = await ready(t);
  for (const [key, value] of [
    ['switch-23', 0],
    ['pwm-22', 0],
    ['release-22', 1],
  ]) {
    const ack = await press(s.gladys, s.fake.host, key, value);
    assert.match(ack.error, /plus listée/, key);
  }
  assert.equal(s.fake.writes.length, 0);
});

test('I1: an off owed on a GPIO now listed as an input is dropped at start, never written', async (t) => {
  const store = new MemoryStore();
  const s = await ready(t, { store, config: { inputs: '', switch_outputs: '22, 17' } });
  await owe(s, 'switch-17');
  assert.equal(s.app.owed.size, 1);
  await s.app.start(raw(s, { inputs: '17', switch_outputs: '22' }));
  assert.equal(s.app.owed.size, 0);
  await until(() => Object.keys(store.data.offs).length === 0);
  await s.step(60_000);
  await sleep(20);
  assert.equal(s.fake.writesOf(17).length, 0);
});

test('I1: before a resend, an off owed on a GPIO now an input is dropped', async (t) => {
  const s = await ready(t, { config: { inputs: '', switch_outputs: '22, 17' } });
  await owe(s, 'switch-17');
  // The configuration changes without start() (the resend checks it itself).
  s.app.config = {
    ...s.app.config,
    inputs: [17],
    outputs: new Map([[22, s.app.config.outputs.get(22)]]),
  };
  await s.step(1000);
  await sleep(20);
  assert.equal(s.app.owed.size, 0);
  assert.equal(s.fake.writesOf(17).length, 0);
});

test('I1: an off owed follows "active low" changed since: the real off level is written', async (t) => {
  const store = new MemoryStore();
  const s = await ready(t, { store });
  s.fake.levels.set(23, 0);
  await owe(s, 'release-23');
  assert.equal(s.app.owed.values().next().value.level, 0);
  await s.app.start(raw(s, { active_low: '23' }));
  await until(() => Object.values(store.data.offs)[0]?.level === 1);
  await s.step(1000);
  await until(() => s.app.owed.size === 0);
  assert.deepEqual(s.fake.writesOf(23).at(-1), { cmd: 'WRITE', gpio: 23, value: 1 });
  assert.equal(s.fake.levels.get(23), 1);
});

test('I2: an "on" never answered is reset, and the off is read again later (late "on" undone)', async (t) => {
  const s = await ready(t);
  let reset;
  s.fake.hook = (cmd, p1, p2, socket) => {
    if (cmd !== CMD.WRITE || p1 !== 22 || p2 !== 1) return undefined;
    socket.once('error', (err) => (reset = err.code));
    return 'silent';
  };
  const on = press(s.gladys, s.fake.host, 'switch-22', 1);
  await until(() => s.app.inflight.size === 1);
  const off = press(s.gladys, s.fake.host, 'switch-22', 0);
  await until(() => s.fake.writesOf(22).length === 1);
  let acks;
  Promise.all([on, off]).then((a) => (acks = a));
  await s.advanceUntil(() => acks !== undefined, { every: 100, ms: 4000 });
  assert.match(acks[0].data, /sans confirmation/);
  assert.match(acks[1].data, /arrêtée \(relue\)/);
  await until(() => reset === 'ECONNRESET');
  // Confirmed, but still owed for the follow-up reads (not counted as unconfirmed).
  assert.equal(s.app.owed.size, 1);
  assert.ok(!/non confirmé/.test(s.app.statusText().text.fr));
  // The "on" lands late (a segment retransmitted): the follow-up undoes it.
  s.fake.levels.set(22, 1);
  await s.step(5000);
  await until(() => s.fake.levels.get(22) === 0);
  // Read again (5 s, 20 s, 60 s), then no longer owed.
  await s.advanceUntil(() => s.app.owed.size === 0, { every: 5000, ms: 200_000 });
  assert.equal(s.fake.levels.get(22), 0);
});

test('I3: "active low", role or address changed while the mode is read: nothing sent', async (t) => {
  const s = await ready(t);
  const changes = [
    (c) => ({ ...c, outputs: new Map([...c.outputs, [22, { kind: 'switch', activeLow: true }]]) }),
    (c) => ({ ...c, outputs: new Map([...c.outputs, [22, { kind: 'pulse', activeLow: false }]]) }),
    (c) => ({ ...c, host: parseHost('10.9.9.9') }),
  ];
  for (const change of changes) {
    const before = s.app.config;
    const held = hold(s, CMD.MODEG);
    const ack = press(s.gladys, s.fake.host, 'switch-22', 1);
    await until(() => held.seen);
    s.app.config = change(before);
    held.release();
    const result = await ack;
    assert.match(result.error ?? '', /plus listée/, String(change));
    s.app.config = before;
  }
  assert.equal(s.fake.writes.length, 0);
});

test('I3: the mode answered too close to the deadline: nothing sent', async (t) => {
  const s = await ready(t, { timings: { answerTimeout: 10_000 } });
  const held = hold(s, CMD.MODEG);
  const ack = press(s.gladys, s.fake.host, 'switch-22', 1);
  await until(() => held.seen);
  await s.advance(3150);
  held.release();
  const result = await ack;
  assert.match(result.error ?? '', /Délai dépassé/);
  assert.equal(s.fake.writes.length, 0);
});

test('I3: stop() while the mode is read: nothing sent, even before the stop ends', async (t) => {
  const s = await ready(t, { config: { switch_outputs: '22, 5' } });
  const held = hold(s, CMD.MODEG);
  const hook = s.fake.hook;
  // An off of GPIO 5 that pigpiod never answers keeps the stop under way (2 s, real time).
  s.fake.hook = (cmd, p1, p2, socket) =>
    cmd === CMD.WRITE && p1 === 5 ? 'silent' : hook(cmd, p1, p2, socket);
  const host = s.app.config.host;
  s.app.owed.set(offKey(host.key, 5), {
    host,
    gpio: 5,
    level: 0,
    at: 0,
    holdUntil: Infinity,
    attempt: 0,
  });
  const ack = press(s.gladys, s.fake.host, 'switch-22', 1);
  await until(() => held.seen);
  const stopping = s.app.stop();
  await until(() => s.fake.requests.some((r) => r.cmd === CMD.WRITE && r.p1 === 5));
  assert.equal(s.app.stopped, false);
  held.release();
  const result = await ack;
  assert.match(result.error ?? '', /en cours d’arrêt/);
  await within(stopping, 4000, 'stop');
  assert.ok(!s.fake.writesOf(22).length);
});

test('I4: an off pressed during a pulse with pigpiod failing is sent again on its timer', async (t) => {
  const s = await ready(t);
  const ack = await press(s.gladys, s.fake.host, 'pulse-23', 1);
  assert.equal(ack.success, true, ack.error);
  assert.equal(s.fake.levels.get(23), 1);
  await owe(s, 'release-23');
  assert.equal(s.fake.levels.get(23), 1);
  await s.step(1000);
  await until(() => s.fake.levels.get(23) === 0);
  await until(() => s.app.owed.size === 0);
});

test('I4: an owed off whose connection opens after a newer "on" left never lands', async (t) => {
  let gate;
  const connect = (opts) => {
    const socket = new net.Socket();
    const go = () => socket.connect(opts.port, opts.host);
    if (gate) gate.push(go);
    else go();
    return socket;
  };
  const s = await ready(t, { connect });
  await owe(s, 'switch-22');
  assert.equal(s.app.owed.size, 1);
  const held = hold(s, CMD.MODEG);
  const on = press(s.gladys, s.fake.host, 'switch-22', 1);
  await until(() => held.seen);
  gate = [];
  await s.advance(1000);
  await until(() => gate.length === 1);
  held.release();
  const ack = await on;
  assert.equal(ack.success, true, ack.error);
  assert.equal(s.fake.levels.get(22), 1);
  const opened = gate;
  gate = undefined;
  for (const go of opened) go();
  await sleep(100);
  assert.equal(s.fake.levels.get(22), 1, 'the older off never lands after the newer on');
  assert.deepEqual(
    s.fake.writesOf(22).map((w) => w.value),
    [1],
  );
});

test('I4: a reading that reaches the Pi sends the owed offs before their timer', async (t) => {
  const s = await ready(t);
  s.fake.levels.set(22, 1);
  await owe(s, 'switch-22');
  assert.equal(s.fake.levels.get(22), 1);
  await within(s.app.read(), 3000, 'read');
  await until(() => s.app.owed.size === 0);
  assert.equal(s.fake.levels.get(22), 0);
});

test('the off of a pulse no longer owed while /data is written: nothing sent', async (t) => {
  const store = new MemoryStore();
  const s = await ready(t, { store });
  let release;
  store.stuck = new Promise((r) => (release = r));
  const ack = press(s.gladys, s.fake.host, 'pulse-23', 1);
  await until(() => s.app.owed.size === 1);
  s.app.owed.clear();
  release();
  store.stuck = undefined;
  const result = await ack;
  assert.match(result.error ?? '', /Annulée par un arrêt/);
  assert.equal(s.fake.writesOf(23).length, 0);
});

test('m1: a pulse refused after an off took its entry: that off stays owed and is sent again', async (t) => {
  const store = new MemoryStore();
  const s = await ready(t, { store });
  let release;
  store.stuck = new Promise((r) => (release = r));
  const pulse = press(s.gladys, s.fake.host, 'pulse-23', 1);
  await until(() => s.app.owed.size === 1);
  await owe(s, 'release-23');
  release();
  store.stuck = undefined;
  const result = await pulse;
  assert.match(result.error ?? '', /Annulée par un arrêt/);
  assert.equal(s.app.owed.size, 1, 'the off taken over is still owed');
  await s.step(1000);
  await until(() => s.app.owed.size === 0);
  assert.ok(s.fake.writesOf(23).every((w) => w.value === 0));
});

test('m2: a GPIO in ALT mode (UART, I2C, SPI) is never switched to output', async (t) => {
  const s = await ready(t);
  s.fake.hook = (cmd) => (cmd === CMD.MODEG ? 4 : undefined);
  for (const [key, value] of [
    ['switch-22', 1],
    ['pwm-18', 40],
    ['pulse-23', 1],
  ]) {
    const ack = await press(s.gladys, s.fake.host, key, value);
    assert.match(ack.error ?? '', /fonction du système/, key);
  }
  assert.equal(s.fake.writes.length, 0);
  assert.equal(s.app.owed.size, 0);
});

test('stop() writes the offs still owed in /data (a save that failed before)', async (t) => {
  const store = new MemoryStore();
  const s = await ready(t, { store });
  await s.fake.close();
  store.failing = true;
  const ack = await press(s.gladys, s.fake.host, 'switch-22', 0);
  assert.match(ack.data, /pas encore envoyé/);
  await sleep(20);
  assert.equal(Object.keys(store.data.offs).length, 0);
  store.failing = false;
  await within(s.app.stop(), 4000, 'stop');
  assert.deepEqual(
    Object.values(store.data.offs).map((o) => [o.gpio, o.level]),
    [[22, 0]],
  );
});
