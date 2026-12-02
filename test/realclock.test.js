// The reading period on a real clock (sped up 50 times): never faster than the
// interval, never a cycle late. The app is stopped in t.after (never hangs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { PigpioApp } from '../src/app.js';
import { MemoryStore } from '../src/store.js';
import { startFakePigpio } from './helpers/fakePigpio.js';
import { memoryLogger, until } from './helpers/app.js';

const SPEED = 50;

test('readings every poll_interval, measured on a real clock', async (t) => {
  const fake = await startFakePigpio();
  const timers = {
    setTimeout: (fn, ms) => setTimeout(fn, Math.max(0, ms) / SPEED),
    clearTimeout: (id) => clearTimeout(id),
  };
  const monotonic = () => performance.now() * SPEED;
  const gladys = createFakeGladys({ selector: 'pigpio', config: {} });
  const app = new PigpioApp({
    gladys,
    logger: memoryLogger().logger,
    store: new MemoryStore(),
    timers,
    monotonic,
  });
  t.after(async () => {
    await app.stop();
    await fake.close();
  });
  const starts = [];
  const read = app.readOnce.bind(app);
  app.readOnce = () => {
    starts.push(monotonic());
    return read();
  };
  await app.boot();
  await app.start({ host: fake.host, inputs: '17', poll_interval: 5 });
  await until(() => starts.length >= 5, 10_000);
  const gaps = starts.slice(1).map((s, i) => s - starts[i]);
  for (const gap of gaps) {
    assert.ok(gap >= 5000 * 0.98 && gap <= 5000 * 1.8, `gaps ${gaps.map(Math.round)}`);
  }
});
