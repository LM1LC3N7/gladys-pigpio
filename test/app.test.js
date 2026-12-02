// Readings, Discovery, notifications, identity, configuration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CMD } from '../src/protocol.js';
import { createAll, D, F, setup, until, within } from './helpers/app.js';
import { startFakePigpio } from './helpers/fakePigpio.js';

const reads = (fake) => fake.requests.filter((r) => r.cmd === CMD.HWVER).length;

test('Discovery: one device, features per role, params; nothing written by a reading', async (t) => {
  const s = await setup(t);
  await s.ready();
  await until(() => s.gladys.fake.discoveredDevices.length === 1);
  const device = s.gladys.fake.discoveredDevices[0];
  assert.equal(device.external_id, D(s.fake.host));
  assert.deepEqual(
    device.features.map((f) => `${f.external_id.split(':').pop()} ${f.category}/${f.type}`),
    [
      'input-17 input/binary',
      'pwm-18 switch/dimmer',
      'switch-22 switch/binary',
      'level-23 input/binary',
      'pulse-23 button/push',
      'release-23 button/push',
    ],
  );
  assert.ok(device.features.every((f) => f.supported_options === undefined));
  const params = Object.fromEntries(device.params.map((p) => [p.name, p.value]));
  assert.deepEqual(params, {
    address: s.fake.host,
    hw_revision: 'a02082',
    pigpio_version: '79',
    active_low: '',
    outputs: '18:pwm,22:switch,23:pulse',
  });
  assert.equal(s.fake.writes.length, 0);
  assert.ok(!s.fake.requests.some((r) => [CMD.WRITE, CMD.PWM].includes(r.cmd)));
});

test('states published for a created device only, on change; inputs notified at once', async (t) => {
  const fake = await startFakePigpio({ levels: { 17: 1, 22: 1 } });
  const s = await setup(t, { fake });
  await s.ready();
  assert.equal(s.gladys.fake.states.length, 0);
  await createAll(s.gladys);
  await s.step(30_000);
  await until(() => s.gladys.fake.lastState(F(fake.host, 'input-17')) === 1);
  assert.equal(s.gladys.fake.lastState(F(fake.host, 'switch-22')), 1);
  assert.equal(s.gladys.fake.lastState(F(fake.host, 'level-23')), 0);
  assert.equal(s.gladys.fake.lastState(F(fake.host, 'pwm-18')), 0);
  await until(() => s.app.notifyState === 'ok');
  const before = s.gladys.fake.states.length;
  // Wiring changes the input: the report comes without waiting for the interval.
  fake.set(17, 0);
  await s.advanceUntil(() => s.gladys.fake.lastState(F(fake.host, 'input-17')) === 0, {
    every: 50,
    ms: 300,
  });
  assert.equal(s.gladys.fake.states.length, before + 1);
  // An alive report publishes nothing.
  fake.alive();
  await s.step(10);
  assert.equal(s.gladys.fake.states.length, before + 1);
});

test('a bouncing input: the last level always reaches Gladys, at most one state per 250 ms', async (t) => {
  const s = await setup(t);
  await s.ready();
  await createAll(s.gladys);
  await s.step(30_000);
  await until(() => s.app.notifyState === 'ok');
  const id = F(s.fake.host, 'input-17');
  const count = () =>
    s.gladys.fake.states.filter((x) => x.device_feature_external_id === id).length;
  const before = count();
  for (let i = 0; i < 40; i += 1) s.fake.set(17, i % 2 ? 0 : 1);
  s.fake.set(17, 1);
  await s.advanceUntil(() => s.gladys.fake.lastState(id) === 1, { every: 50, ms: 2000 });
  await s.step(1000);
  await until(() => s.app.pending.size === 0);
  assert.ok(count() - before <= 3, `${count() - before} states`);
  assert.equal(s.gladys.fake.lastState(id), 1);
});

test('readings: at once, then every interval from the start of the previous one; a saved configuration reads nothing sooner', async (t) => {
  const s = await setup(t);
  await s.ready();
  assert.equal(reads(s.fake), 1);
  await s.step(29_000);
  assert.equal(reads(s.fake), 1);
  await s.step(1000);
  await until(() => reads(s.fake) === 2);
  await within(s.gladys.fake.configUpdated({ ...s.gladys.fake.config, pulse_ms: 800 }), 3000);
  s.gladys.emit('connected');
  await s.step(10);
  assert.equal(reads(s.fake), 2);
  await s.step(30_000);
  await until(() => reads(s.fake) === 3);
  // The test button: no reading younger than 5 s.
  const ack = await within(s.gladys.fake.action('test_connection'), 3000);
  assert.equal(ack.success, true);
  assert.match(ack.data.message, /Connecté à pigpiod/);
  assert.equal(reads(s.fake), 3);
});

test('another Raspberry Pi at the address: no state, "on" refused, said in the status', async (t) => {
  const s = await setup(t);
  await s.ready();
  await createAll(s.gladys);
  s.fake.revision = 0xa22082;
  await s.step(30_000);
  await until(() => s.app.info.state === 'other');
  await until(() =>
    /Un autre Raspberry Pi/.test(s.gladys.fake.connectionStatus?.message?.fr ?? ''),
  );
  assert.equal(s.gladys.fake.connectionStatus.connected, false);
  const states = s.gladys.fake.states.length;
  s.fake.set(17, 1);
  await s.step(30_000);
  assert.equal(s.gladys.fake.states.length, states);
  const device = s.gladys.fake.devices[0];
  const ack = await within(
    s.gladys.fake.setValue(device, { external_id: F(s.fake.host, 'switch-22') }, 1),
  );
  assert.equal(ack.success, false);
  assert.match(ack.error, /Identité/);
  assert.equal(s.fake.writes.length, 0);
});

test('pigpiod unreachable, or not pigpiod: said in the status, never "connected"', async (t) => {
  const s = await setup(t, { config: { host: '127.0.0.1:1' } });
  await s.step(0);
  await until(() => s.app.info?.state === 'unreachable');
  await until(() => /injoignable/.test(s.gladys.fake.connectionStatus?.message?.fr ?? ''));
  assert.equal(s.gladys.fake.connectionStatus.connected, false);
});

test('the configuration unreadable at a reconnection: status, asked again 5 s later, then running', async (t) => {
  const s = await setup(t);
  await s.ready();
  const original = s.gladys.getConfig.bind(s.gladys);
  let calls = 0;
  s.gladys.getConfig = () => (++calls === 1 ? Promise.reject(new Error('busy')) : original());
  s.gladys.emit('connected');
  await until(() => /illisible/.test(s.gladys.fake.connectionStatus?.message?.fr ?? ''));
  await s.step(5000);
  await until(() => calls === 2);
  await until(() => s.gladys.fake.connectionStatus?.connected === true);
});

test('a configuration that cannot run: said, nothing read', async (t) => {
  const s = await setup(t, { config: { inputs: '17', switch_outputs: '17' } });
  await s.step(0);
  await until(() => /deux listes/.test(s.gladys.fake.connectionStatus?.message?.fr ?? ''));
  assert.equal(s.fake.connections, 0);
});

test('a silent notification socket is replaced at the next reading', async (t) => {
  const s = await setup(t);
  await s.ready();
  await createAll(s.gladys);
  await s.step(30_000);
  await until(() => s.app.notifyState === 'ok');
  // pigpiod silent for 150 s (no alive report): the socket is closed...
  await s.step(150_000);
  await until(() => s.app.notifyState === 'down');
  // ...and the next reading opens a new one.
  await s.step(30_001);
  // (a reading still closing when its timer fired: the next one right after it)
  await s.step(10);
  await until(() => s.app.notifyState === 'ok' && s.fake.notifiers.size === 1);
  assert.ok(s.fake.requests.filter((r) => r.cmd === CMD.NOIB).length >= 2);
});

test('nothing stale at a reconnection: states only from the next fresh reading', async (t) => {
  const fake = await startFakePigpio({ levels: { 17: 1 } });
  const s = await setup(t, { fake });
  await s.ready();
  await createAll(s.gladys);
  await s.step(30_000);
  await until(() => s.gladys.fake.lastState(F(fake.host, 'input-17')) === 1);
  const count = s.gladys.fake.states.length;
  s.gladys.emit('connected');
  await until(() => s.app.published.size === 0);
  await s.step(10);
  assert.equal(s.gladys.fake.states.length, count, 'no cached value sent again');
  await s.step(30_000);
  await until(() => s.gladys.fake.states.length > count);
  assert.equal(s.gladys.fake.states.at(-1).state !== undefined, true);
});

test('the device recreated from another revision: notified levels no longer published', async (t) => {
  const s = await setup(t);
  await s.ready();
  await createAll(s.gladys);
  await s.step(30_000);
  await until(() => s.app.notifyState === 'ok');
  const device = structuredClone(s.gladys.fake.devices[0]);
  device.params = device.params.map((p) =>
    p.name === 'hw_revision' ? { ...p, value: 'ffff' } : p,
  );
  await within(s.gladys.fake.deviceUpdated(device));
  await until(() => s.app.info.state === 'other');
  const count = s.gladys.fake.states.length;
  s.fake.set(17, 1);
  await s.step(300);
  await s.step(300);
  assert.equal(s.gladys.fake.states.length, count);
});
