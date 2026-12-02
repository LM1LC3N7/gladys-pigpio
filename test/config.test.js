import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, parseGpioList, parseHost } from '../src/config.js';

test('addresses: IPv4 or host name, port 8888 by default, ids without dots or colons', () => {
  assert.deepEqual(parseHost('192.168.1.50'), {
    address: '192.168.1.50',
    port: 8888,
    key: '192.168.1.50',
    id: '192-168-1-50',
  });
  assert.equal(parseHost('Pi.LAN:8889').id, 'pi-lan-8889');
  for (const bad of [
    '',
    '0.1.2.3',
    '224.0.0.1',
    '255.255.255.255',
    'a b',
    'h:0',
    'h:70000',
    'x\ry',
    '1.2.3',
    'http://x',
    '[::1]',
  ]) {
    assert.equal(parseHost(bad), undefined, bad);
  }
});

test('GPIO lists: BCM 2 to 27, strict digits, duplicates once, junk counted', () => {
  assert.deepEqual(parseGpioList('17, 27;22 17'), { list: [17, 27, 22], invalid: 0 });
  assert.deepEqual(parseGpioList('0, 1, 28, 2.5, x, -3, 017'), { list: [], invalid: 7 });
  assert.deepEqual(parseGpioList(undefined), { list: [], invalid: 0 });
  assert.deepEqual(parseGpioList(5), { list: [5], invalid: 0 });
});

test('outputs off by default; roles; active low only on outputs', () => {
  const c = normalizeConfig({
    host: '10.0.0.2',
    inputs: '17',
    switch_outputs: '22',
    pulse_outputs: '23',
    pwm_outputs: '18',
    active_low: '23, 17',
  });
  assert.equal(c.allowOutputs, false);
  assert.equal(c.problem, undefined);
  assert.deepEqual(c.inputs, [17]);
  assert.deepEqual(c.outputs.get(22), { kind: 'switch', activeLow: false });
  assert.deepEqual(c.outputs.get(23), { kind: 'pulse', activeLow: true });
  assert.deepEqual(c.outputs.get(18), { kind: 'pwm', activeLow: false });
  assert.equal(c.invalid, 1, 'active low on an input');
  assert.equal(c.pollMs, 30_000);
  assert.equal(c.pulseMs, 500);
  assert.equal(
    normalizeConfig({ host: 'x', allow_outputs: 'true', inputs: '4' }).allowOutputs,
    true,
  );
});

test('a GPIO in two lists, no GPIO, no host: the configuration cannot run', () => {
  assert.equal(
    normalizeConfig({ host: 'x', inputs: '17', switch_outputs: '17' }).problem,
    'gpioTwice',
  );
  assert.equal(normalizeConfig({ host: 'x' }).problem, 'noGpio');
  assert.equal(normalizeConfig({ inputs: '17' }).problem, 'noHost');
  assert.equal(normalizeConfig({ host: '0.0.0.0', inputs: '17' }).problem, 'hostInvalid');
  assert.equal(normalizeConfig(null).problem, 'noHost');
});

test('numbers bounded; empty text is the default, never 0', () => {
  const c = normalizeConfig({ host: 'x', inputs: '4', poll_interval: '', pulse_ms: 99999 });
  assert.equal(c.pollMs, 30_000);
  assert.equal(c.pulseMs, 10_000);
  assert.equal(normalizeConfig({ host: 'x', inputs: '4', poll_interval: 1 }).pollMs, 5000);
});
