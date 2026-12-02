// "Off" (protective): never blocked, owed until confirmed, kept in /data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAll, F, press, setup, sleep, until, within } from './helpers/app.js';
import { startFakePigpio } from './helpers/fakePigpio.js';
import { CMD } from '../src/protocol.js';
import { MemoryStore } from '../src/store.js';

async function ready(t, options) {
  const s = await setup(t, options);
  await s.ready();
  await createAll(s.gladys);
  return s;
}

test('off lost on the way: owed (memory, /data, status), sent again on its own timer until confirmed', async (t) => {
  const store = new MemoryStore();
  const s = await ready(t, { store });
  s.fake.levels.set(22, 1);
  s.fake.hook = (cmd) => (cmd === CMD.WRITE ? 'close' : undefined);
  const ack = await press(s.gladys, s.fake.host, 'switch-22', 0);
  assert.equal(ack.success, true, ack.error);
  assert.match(ack.data, /Arrêt envoyé sans confirmation/);
  assert.equal(s.app.owed.size, 1);
  await until(() => Object.keys(store.data.offs).length === 1);
  await until(() => /non confirmé/.test(s.gladys.fake.connectionStatus?.message?.fr ?? ''));
  s.fake.hook = undefined;
  await s.step(1000);
  await until(() => s.app.owed.size === 0);
  assert.equal(s.fake.levels.get(22), 0);
  await until(() => Object.keys(store.data.offs).length === 0);
});

test('off with pigpiod unreachable: "not sent yet", retried without end, delays growing', async (t) => {
  const s = await ready(t);
  const dead = { ...s.app.config, host: { ...s.app.config.host } };
  const fake = s.fake;
  await fake.close();
  const ack = await press(s.gladys, fake.host, 'switch-22', 0);
  assert.match(ack.data, /pas encore envoyé/);
  for (let i = 0; i < 8; i += 1) await s.step(60_000);
  assert.equal(s.app.owed.size, 1);
  assert.ok(s.app.owed.values().next().value.attempt >= 6);
  assert.ok(dead);
});

test('at start, the offs kept in /data go before the configuration is read', async (t) => {
  const fake = await startFakePigpio({ levels: { 23: 1 } });
  const store = new MemoryStore({
    offs: { [`${fake.host}|23`]: { host: fake.host, gpio: 23, level: 0, at: 1 } },
  });
  const s = await setup(t, { fake, store, start: false });
  await until(() => fake.levels.get(23) === 0);
  assert.equal(s.app.config, undefined);
  await until(() => Object.keys(store.data.offs).length === 0);
});

test('a pulse interrupted by an off button: off at once, no second off later', async (t) => {
  const s = await ready(t);
  await press(s.gladys, s.fake.host, 'pulse-23', 1);
  assert.equal(s.fake.levels.get(23), 1);
  const ack = await press(s.gladys, s.fake.host, 'release-23', 1);
  assert.equal(ack.success, true, ack.error);
  assert.match(ack.data, /arrêtée \(relue\)/);
  assert.equal(s.fake.levels.get(23), 0);
  const count = s.fake.writesOf(23).length;
  await s.step(1000);
  await sleep(20);
  assert.equal(s.fake.writesOf(23).length, count);
  assert.equal(s.app.owed.size, 0);
});

test('stop during a pulse: the off is sent before leaving', async (t) => {
  const s = await ready(t);
  await press(s.gladys, s.fake.host, 'pulse-23', 1);
  assert.equal(s.fake.levels.get(23), 1);
  await within(s.app.stop(), 4000, 'stop');
  assert.equal(s.fake.levels.get(23), 0);
});

test('an "on" waiting behind another one for the same GPIO is cancelled by an off', async (t) => {
  const s = await ready(t);
  s.fake.latency = 300;
  const first = press(s.gladys, s.fake.host, 'switch-22', 1);
  const second = press(s.gladys, s.fake.host, 'pwm-18', 30);
  await until(() => s.fake.writes.length === 1 || s.app.inflight.size > 0);
  const queued = press(s.gladys, s.fake.host, 'switch-22', 1);
  const off = press(s.gladys, s.fake.host, 'switch-22', 0);
  const [a, , c, d] = await Promise.all([first, second, queued, off]);
  assert.equal(a.success, true, a.error);
  assert.equal(c.success, false);
  assert.match(c.error, /Annulée par un arrêt/);
  assert.equal(d.success, true, d.error);
  assert.equal(s.fake.levels.get(22), 0);
  // The first "on" was in flight: the off goes again after its answer; the queued "on" never left.
  const values = s.fake.writesOf(22).map((w) => w.value);
  assert.equal(values.filter((v) => v === 1).length, 1, `${values}`);
  assert.equal(values[0], 1);
  assert.equal(values.at(-1), 0);
});

test('an "on" in flight when the off comes: the off is written again after its answer', async (t) => {
  const s = await ready(t);
  let freeOn;
  s.fake.hook = (cmd, p1, p2, socket) => {
    if (cmd === CMD.WRITE && p2 === 1) {
      // The "on" reaches pigpiod late, after the off.
      freeOn = () => {
        s.fake.answer(cmd, p1, p2);
        const out = Buffer.alloc(16);
        out.writeUInt32LE(cmd, 0);
        out.writeUInt32LE(p1, 4);
        out.writeUInt32LE(p2, 8);
        socket.write(out);
      };
      return 'silent';
    }
    return undefined;
  };
  const on = press(s.gladys, s.fake.host, 'switch-22', 1);
  await until(() => s.app.inflight.size === 1);
  const off = press(s.gladys, s.fake.host, 'switch-22', 0);
  await until(() => s.fake.writesOf(22).length === 1);
  freeOn();
  const [a, b] = await Promise.all([on, off]);
  assert.equal(a.success, true, a.error);
  assert.equal(b.success, true, b.error);
  assert.equal(s.fake.levels.get(22), 0);
  assert.deepEqual(
    s.fake.writesOf(22).map((w) => w.value),
    [0, 1, 0],
  );
  // Written again on the same connection, then read back once (the other READ is the "on" read back):
  // no second attempt needed.
  const reads22 = s.fake.requests.filter((r) => r.cmd === CMD.READ && r.p1 === 22);
  assert.equal(reads22.length, 2);
});

test('off needs neither the configuration nor the identity; a stuck reading never delays it', async (t) => {
  const s = await ready(t);
  s.fake.hook = (cmd) => (cmd === CMD.BR1 ? 'silent' : undefined);
  s.fake.levels.set(22, 1);
  const reading = s.app.read();
  await until(() => s.fake.requests.some((r) => r.cmd === CMD.BR1));
  s.fake.revision = 0xa22082;
  s.app.config = undefined;
  const ack = await press(s.gladys, s.fake.host, 'switch-22', 0);
  assert.equal(ack.success, true, ack.error);
  assert.equal(s.fake.levels.get(22), 0);
  await s.advanceUntil(() => !s.app.reading, { ms: 5000 });
  await reading;
});

test('off from the device params before the configuration: active low respected', async (t) => {
  const s = await ready(t, { config: { active_low: '22' } });
  const device = structuredClone(s.gladys.fake.devices[0]);
  assert.equal(device.params.find((p) => p.name === 'active_low').value, '22');
  s.app.config = undefined;
  const ack = await within(
    s.gladys.fake.setValue(device, { external_id: F(s.fake.host, 'switch-22') }, 0),
  );
  assert.equal(ack.success, true, ack.error);
  assert.deepEqual(s.fake.writes.at(-1), { cmd: 'WRITE', gpio: 22, value: 1 });
});

test('a newer "on" that leaves replaces an owed off; one refused does not', async (t) => {
  const s = await ready(t);
  s.fake.hook = (cmd, p1, p2) => (cmd === CMD.WRITE && p2 === 0 ? 'close' : undefined);
  await press(s.gladys, s.fake.host, 'switch-22', 0);
  assert.equal(s.app.owed.size, 1);
  s.app.config = { ...s.app.config, allowOutputs: false };
  await press(s.gladys, s.fake.host, 'switch-22', 1);
  assert.equal(s.app.owed.size, 1, 'refused: the off stays owed');
  s.app.config = { ...s.app.config, allowOutputs: true };
  const ack = await press(s.gladys, s.fake.host, 'switch-22', 1);
  assert.equal(ack.success, true, ack.error);
  assert.equal(s.app.owed.size, 0);
  s.fake.hook = undefined;
  await s.step(60_000);
  await sleep(20);
  assert.equal(s.fake.levels.get(22), 1, 'the old off never lands after the newer on');
});

test('a pulse refused while an off of the same GPIO is owed', async (t) => {
  const s = await ready(t);
  s.fake.hook = (cmd, p1, p2) => (cmd === CMD.WRITE && p2 === 0 ? 'close' : undefined);
  await press(s.gladys, s.fake.host, 'release-23', 1);
  const ack = await press(s.gladys, s.fake.host, 'pulse-23', 1);
  assert.match(ack.error, /attend encore sa confirmation/);
  assert.ok(!s.fake.writesOf(23).some((w) => w.value === 1));
});

test('a full command queue never blocks an off', async (t) => {
  const s = await ready(t, { config: { switch_outputs: '5, 6, 12, 13, 16, 19, 20, 21, 22' } });
  s.fake.hook = (cmd) => (cmd === CMD.HWVER ? 'silent' : undefined);
  const acks = [5, 6, 12, 13, 16, 19, 20, 21].map((g) =>
    press(s.gladys, s.fake.host, `switch-${g}`, 1),
  );
  await until(() => s.app.waiting === 8);
  const full = await press(s.gladys, s.fake.host, 'switch-22', 1);
  assert.match(full.error, /Trop de commandes/);
  s.fake.levels.set(22, 1);
  s.fake.hook = (cmd, p1, p2, socket) =>
    cmd === CMD.HWVER && socket.remotePort !== undefined && s.app.waiting === 8
      ? 'silent'
      : undefined;
  const off = await press(s.gladys, s.fake.host, 'switch-22', 0);
  assert.equal(off.success, true, off.error);
  assert.equal(s.fake.levels.get(22), 0);
  await s.advanceUntil(() => s.app.waiting === 0, { every: 500, ms: 10_000 });
  await Promise.all(acks);
});

test('an off acknowledged but not applied: never "confirmed", stays owed', async (t) => {
  const s = await ready(t);
  s.fake.levels.set(22, 1);
  s.fake.hook = (cmd, p1, p2) => (cmd === CMD.WRITE && p2 === 0 ? 0 : undefined);
  const ack = await press(s.gladys, s.fake.host, 'switch-22', 0);
  assert.equal(ack.success, true, ack.error);
  assert.match(ack.data, /sans confirmation/);
  assert.equal(s.app.owed.size, 1);
  s.fake.hook = undefined;
  await s.step(1000);
  await until(() => s.app.owed.size === 0);
  assert.equal(s.fake.levels.get(22), 0);
});

test('an "on" waits for the off of its GPIO being sent: the older off never lands after it', async (t) => {
  const s = await ready(t);
  s.fake.levels.set(22, 1);
  s.fake.hook = (cmd, p1, p2, socket) => {
    if (cmd !== CMD.WRITE || p2 !== 0) return undefined;
    // pigpiod applies this off late.
    setTimeout(() => {
      s.fake.answer(cmd, p1, p2);
      const out = Buffer.alloc(16);
      out.writeUInt32LE(cmd, 0);
      out.writeUInt32LE(p1, 4);
      out.writeUInt32LE(p2, 8);
      if (!socket.destroyed) socket.write(out);
    }, 150);
    return 'silent';
  };
  const off = press(s.gladys, s.fake.host, 'switch-22', 0);
  await until(() => s.fake.requests.some((r) => r.cmd === CMD.WRITE && r.p1 === 22));
  const on = press(s.gladys, s.fake.host, 'switch-22', 1);
  const [a, b] = await Promise.all([off, on]);
  assert.equal(a.success, true, a.error);
  assert.equal(b.success, true, b.error);
  assert.equal(s.fake.levels.get(22), 1, 'the newer "on" wins');
});

// Review r2, scenario M: the mode is read before the first WRITE of an owed off.
async function owedOff(t, gpio, mode, { config } = {}) {
  const fake = await startFakePigpio({ levels: { [gpio]: 1 } });
  fake.hook = (cmd) => {
    if (cmd !== CMD.MODEG) return undefined;
    return typeof mode === 'function' ? mode() : mode;
  };
  const store = new MemoryStore({
    offs: { [`${fake.host}|${gpio}`]: { host: fake.host, gpio, level: 0, at: 1 } },
  });
  const s = await setup(t, { fake, store, config, boot: false, start: false });
  await within(s.gladys.connect(), 5000, 'connect');
  await until(() => s.app.config);
  await s.ready();
  return s;
}

test('r2 M: an owed off on a GPIO now in ALT mode (UART 14) is dropped without a WRITE', async (t) => {
  const s = await owedOff(t, 14, 4);
  await until(() => s.app.owed.size === 0);
  assert.equal(s.fake.writes.length, 0);
  assert.equal(Object.keys(s.store.data.offs).length, 0);
  await until(() =>
    /GPIO 14 : arrêt abandonné/.test(s.gladys.fake.connectionStatus?.message?.fr ?? ''),
  );
  assert.ok(s.lines.some((l) => /GPIO 14 of .*off dropped/.test(l)));
  assert.ok(!/non confirmé/.test(s.gladys.fake.connectionStatus?.message?.fr ?? ''));
});

test('r2 M: an owed off on an input in no output list is dropped without a WRITE', async (t) => {
  const s = await owedOff(t, 14, 0);
  await until(() => s.app.owed.size === 0);
  assert.equal(s.fake.writes.length, 0);
  assert.equal(Object.keys(s.store.data.offs).length, 0);
});

test('r2 M: an owed off on a configured output back to input (Pi restarted) is written', async (t) => {
  const s = await owedOff(t, 22, 0);
  await until(() => s.app.owed.size === 0);
  assert.deepEqual(s.fake.writesOf(22), [{ cmd: 'WRITE', gpio: 22, value: 0 }]);
});

test('r2 M: MODEG failing never blocks an owed off', async (t) => {
  const s = await owedOff(t, 14, -1);
  await until(() => s.app.owed.size === 0);
  assert.deepEqual(s.fake.writesOf(14), [{ cmd: 'WRITE', gpio: 14, value: 0 }]);
});

test('r2 m1: a pulse during the follow-up readings of an off is refused with its own message', async (t) => {
  const s = await ready(t);
  s.app.owed.set(`${s.fake.host}|23`, {
    host: s.app.config.host,
    gpio: 23,
    level: 0,
    at: 1,
    holdUntil: 0,
    attempt: 0,
    check: true,
  });
  const ack = await press(s.gladys, s.fake.host, 'pulse-23', 1);
  assert.match(ack.error ?? '', /Relecture de suivi/);
  assert.equal(s.fake.writes.length, 0);
});
