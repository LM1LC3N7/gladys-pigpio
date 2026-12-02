// "On" commands: switch, PWM, pulse. Off by default, listed GPIO only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAll, press, setup, until, within } from './helpers/app.js';
import { startFakePigpio } from './helpers/fakePigpio.js';
import { CMD } from '../src/protocol.js';
import { MemoryStore } from '../src/store.js';

async function ready(t, options) {
  const s = await setup(t, options);
  await s.ready();
  await createAll(s.gladys);
  return s;
}

test('outputs off by default: "on" refused, nothing sent; off still goes', async (t) => {
  const s = await ready(t, { config: { allow_outputs: undefined } });
  for (const [key, value] of [
    ['switch-22', 1],
    ['pwm-18', 40],
    ['pulse-23', 1],
  ]) {
    const ack = await press(s.gladys, s.fake.host, key, value);
    assert.equal(ack.success, false, key);
    assert.match(ack.error, /Sorties non autorisées/);
  }
  assert.equal(s.fake.writes.length, 0);
  const ack = await press(s.gladys, s.fake.host, 'switch-22', 0);
  assert.equal(ack.success, true, ack.error);
  assert.deepEqual(s.fake.writes, [{ cmd: 'WRITE', gpio: 22, value: 0 }]);
});

test('switch on: identity and mode read first, written, read back', async (t) => {
  const s = await ready(t);
  const ack = await press(s.gladys, s.fake.host, 'switch-22', 1);
  assert.equal(ack.success, true, ack.error);
  assert.match(ack.data, /activée \(relue\)/);
  assert.equal(s.fake.levels.get(22), 1);
  const cmds = s.fake.requests.slice(-4).map((r) => r.cmd);
  assert.deepEqual(cmds, [CMD.HWVER, CMD.MODEG, CMD.WRITE, CMD.READ]);
});

test('read back not matching: "not applied yet", never success text', async (t) => {
  const s = await ready(t);
  s.fake.hook = (cmd, p1) => (cmd === CMD.READ && p1 === 22 ? 0 : undefined);
  const ack = await press(s.gladys, s.fake.host, 'switch-22', 1);
  assert.match(ack.data, /ne montre pas encore/);
});

test('a GPIO not listed, a read-only feature, a bad value: refused, nothing sent', async (t) => {
  const s = await ready(t);
  for (const [key, value, re] of [
    ['switch-5', 1, /plus listée/],
    ['switch-5', 0, /plus listée/],
    ['switch-23', 1, /plus listée/],
    ['input-17', 1, /lecture seule/],
    ['level-23', 0, /lecture seule/],
    ['switch-22', 2, /Valeur refusée/],
    ['pwm-18', 101, /Valeur refusée/],
    ['pwm-18', 50.5, /Valeur refusée/],
    ['pulse-23', 0, /Valeur refusée/],
  ]) {
    const ack = await press(s.gladys, s.fake.host, key, value);
    assert.equal(ack.success, false, key);
    assert.match(ack.error, re, key);
  }
  assert.equal(s.fake.writes.length, 0);
});

test('pigpiod refuses the GPIO (-x mask): said, not a success', async (t) => {
  const s = await ready(t);
  s.fake.refuse.set(22, -41);
  const ack = await press(s.gladys, s.fake.host, 'switch-22', 1);
  assert.equal(ack.success, false);
  assert.match(ack.error, /option -x/);
});

test('PWM: duty from the range, active low inverted, read back', async (t) => {
  const s = await ready(t, { config: { active_low: '18' } });
  let ack = await press(s.gladys, s.fake.host, 'pwm-18', 40);
  assert.equal(ack.success, true, ack.error);
  assert.deepEqual(s.fake.writes.at(-1), { cmd: 'PWM', gpio: 18, value: 255 - 102 });
  assert.match(ack.data, /40 %/);
  ack = await press(s.gladys, s.fake.host, 'pwm-18', 0);
  assert.equal(ack.success, true, ack.error);
  assert.deepEqual(s.fake.writes.at(-1), { cmd: 'WRITE', gpio: 18, value: 1 }, 'off = high level');
});

test('pulse: the off is in /data before the first byte, sent after the pulse length', async (t) => {
  const store = new MemoryStore();
  const s = await ready(t, { store });
  let keptAtWrite;
  s.fake.hook = (cmd, p1, p2) => {
    if (cmd === CMD.WRITE && p2 === 1) keptAtWrite = structuredClone(store.data);
    return undefined;
  };
  const ack = await press(s.gladys, s.fake.host, 'pulse-23', 1);
  assert.equal(ack.success, true, ack.error);
  assert.match(ack.data, /arrêt dans 500 ms/);
  assert.deepEqual(
    Object.values(keptAtWrite.offs).map((o) => [o.gpio, o.level]),
    [[23, 0]],
  );
  assert.equal(s.fake.levels.get(23), 1);
  await s.step(499);
  assert.equal(s.fake.levels.get(23), 1);
  await s.step(1);
  await until(() => s.fake.levels.get(23) === 0);
  await until(() => Object.keys(store.data.offs).length === 0);
  assert.deepEqual(
    s.fake.writesOf(23).map((w) => w.value),
    [1, 0],
  );
});

test('pulse refused: /data not written, /data unreadable, output already active', async (t) => {
  const store = new MemoryStore();
  const s = await ready(t, { store });
  store.failing = true;
  let ack = await press(s.gladys, s.fake.host, 'pulse-23', 1);
  assert.match(ack.error, /non écrit dans \/data/);
  store.failing = false;
  s.fake.levels.set(23, 1);
  ack = await press(s.gladys, s.fake.host, 'pulse-23', 1);
  assert.match(ack.error, /déjà active/);
  s.fake.levels.set(23, 0);
  s.app.storeState = 'unreadable';
  ack = await press(s.gladys, s.fake.host, 'pulse-23', 1);
  assert.match(ack.error, /\/data illisible/);
  assert.equal(s.fake.writesOf(23).length, 0);
  assert.equal(s.app.owed.size, 0);
});

test('the option unchecked while a pulse waits for /data: nothing sent, off not owed', async (t) => {
  const store = new MemoryStore();
  const s = await ready(t, { store });
  let release;
  store.stuck = new Promise((r) => (release = r));
  const ack = press(s.gladys, s.fake.host, 'pulse-23', 1);
  await until(() => s.app.owed.size === 1);
  s.app.config = { ...s.app.config, allowOutputs: false };
  release();
  store.stuck = undefined;
  const result = await ack;
  assert.equal(result.success, false);
  assert.match(result.error, /non autorisées/);
  assert.equal(s.fake.writesOf(23).length, 0);
  await until(() => s.app.owed.size === 0);
});

test('a scene on 5 slow outputs: all 5 done', async (t) => {
  const fake = await startFakePigpio();
  const s = await ready(t, {
    fake,
    config: { switch_outputs: '5, 6, 12, 13, 16', pulse_outputs: '', pwm_outputs: '' },
  });
  fake.latency = 150;
  const acks = await within(
    Promise.all([5, 6, 12, 13, 16].map((g) => press(s.gladys, fake.host, `switch-${g}`, 1))),
    8000,
  );
  assert.ok(
    acks.every((a) => a.success),
    JSON.stringify(acks),
  );
  for (const g of [5, 6, 12, 13, 16]) assert.equal(fake.levels.get(g), 1);
});

test('pigpiod silent after the write: "sent, without confirmation" within the budget', async (t) => {
  const s = await ready(t);
  s.fake.hook = (cmd, p1, p2) => {
    if (cmd !== CMD.WRITE) return undefined;
    s.fake.answer(cmd, p1, p2);
    return 'silent';
  };
  const ack = press(s.gladys, s.fake.host, 'switch-22', 1);
  await s.advanceUntil(() => s.app.inflight.size === 0 && s.app.waiting === 0, {
    every: 100,
    ms: 5000,
  });
  const result = await ack;
  assert.equal(result.success, true, result.error);
  assert.match(result.data, /sans confirmation/);
});

test('the option unchecked: refused at once, even behind a slow command of the same GPIO', async (t) => {
  const s = await ready(t);
  s.fake.latency = 400;
  const first = press(s.gladys, s.fake.host, 'switch-22', 1);
  await until(() => s.app.waiting === 1);
  s.app.config = { ...s.app.config, allowOutputs: false };
  const started = Date.now();
  const second = await press(s.gladys, s.fake.host, 'switch-22', 1);
  assert.match(second.error, /non autorisées/);
  assert.ok(Date.now() - started < 300, `${Date.now() - started} ms`);
  s.fake.latency = 0;
  await s.advanceUntil(() => s.app.waiting === 0, { every: 500, ms: 10_000 });
  await first;
});
