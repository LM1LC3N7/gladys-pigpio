import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore, sanitize } from '../src/store.js';

const NOW = 1_800_000_000_000;

test('sanitize keeps well-formed offs only; a date in the future is now', () => {
  const data = sanitize(
    {
      offs: {
        '10.0.0.2|23': { host: '10.0.0.2', gpio: 23, level: 0, at: NOW + 1000 },
        '10.0.0.2|1': { host: '10.0.0.2', gpio: 1, level: 0, at: 1 },
        'x|22': { host: '10.0.0.2', gpio: 22, level: 0, at: 1 },
        '10.0.0.2|24': { host: '10.0.0.2', gpio: 24, level: 2, at: 1 },
        __proto__: { host: '10.0.0.2', gpio: 25, level: 1 },
      },
    },
    NOW,
  );
  assert.deepEqual(data, {
    offs: { '10.0.0.2|23': { host: '10.0.0.2', gpio: 23, level: 0, at: NOW } },
  });
  assert.deepEqual(sanitize(null), { offs: {} });
});

test('FileStore: empty, written, read back; unreadable is never overwritten', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pigpio-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new FileStore({ dir, now: () => NOW });
  assert.equal((await store.load()).state, 'empty');
  const offs = { '10.0.0.2|23': { host: '10.0.0.2', gpio: 23, level: 1, at: NOW } };
  assert.equal(await store.save({ offs }), true);
  assert.deepEqual((await store.load()).data, { offs });
  await writeFile(join(dir, 'pigpio.json'), '{not json');
  assert.equal((await store.load()).state, 'unreadable');
  const other = join(dir, 'other');
  await mkdir(other);
  await symlink(join(dir, 'pigpio.json'), join(other, 'pigpio.json'));
  assert.equal(
    (await new FileStore({ dir: other }).load()).state,
    'unreadable',
    'a link is refused',
  );
  assert.equal(await readFile(join(dir, 'pigpio.json'), 'utf8'), '{not json');
});
