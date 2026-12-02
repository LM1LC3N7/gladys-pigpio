import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CMD,
  bit,
  decodeAnswer,
  decodeReport,
  encode,
  isLevelReport,
  isPi5,
  maskOf,
  revisionText,
} from '../src/protocol.js';

const answer = (cmd, p1, p2, res, unsigned = false) => {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(cmd, 0);
  b.writeUInt32LE(p1, 4);
  b.writeUInt32LE(p2, 8);
  if (unsigned) b.writeUInt32LE(res, 12);
  else b.writeInt32LE(res, 12);
  return b;
};

test('a request is 16 bytes, little endian, no extension', () => {
  assert.deepEqual(
    [...encode(CMD.WRITE, 17, 1)],
    [4, 0, 0, 0, 17, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
  );
});

test('an answer must echo cmd, p1 and p2; results signed except BR1, HWVER, PIGPV', () => {
  assert.deepEqual(decodeAnswer(answer(CMD.READ, 17, 0, 1), CMD.READ, 17), { res: 1 });
  assert.deepEqual(decodeAnswer(answer(CMD.WRITE, 17, 1, -41), CMD.WRITE, 17, 1), { res: -41 });
  assert.equal(decodeAnswer(answer(CMD.READ, 18, 0, 1), CMD.READ, 17), undefined);
  assert.equal(decodeAnswer(answer(CMD.WRITE, 17, 0, 1), CMD.READ, 17), undefined, 'another cmd');
  assert.equal(decodeAnswer(answer(CMD.WRITE, 17, 0, 0), CMD.WRITE, 17, 1), undefined);
  assert.equal(decodeAnswer(answer(CMD.READ, 17, 0, 1).subarray(0, 15), CMD.READ, 17), undefined);
  assert.deepEqual(decodeAnswer(answer(CMD.BR1, 0, 0, 0x80000001, true), CMD.BR1), {
    res: 0x80000001,
  });
});

test('reports: 12 bytes, level reports only without event, watchdog, alive flags', () => {
  const b = Buffer.alloc(12);
  b.writeUInt16LE(5, 0);
  b.writeUInt16LE(0, 2);
  b.writeUInt32LE(1234, 4);
  b.writeUInt32LE(1 << 17, 8);
  const r = decodeReport(b);
  assert.deepEqual(r, { seqno: 5, flags: 0, tick: 1234, level: 1 << 17 });
  assert.ok(isLevelReport(r));
  for (const flags of [1 << 5, 1 << 6, 1 << 7]) assert.ok(!isLevelReport({ ...r, flags }));
  assert.equal(bit(r.level, 17), 1);
  assert.equal(bit(r.level, 16), 0);
  assert.equal(maskOf([17, 27, 31]), ((1 << 17) | (1 << 27) | (1 << 31)) >>> 0);
});

test('revisions: hexadecimal, Pi 5 (BCM2712) recognised', () => {
  assert.equal(revisionText(0xa02082), 'a02082');
  assert.equal(revisionText(0x0e), '000e');
  assert.equal(isPi5(0xc04170), true);
  assert.equal(isPi5(0xd04170), true);
  assert.equal(isPi5(0xa02082), false);
  assert.equal(isPi5(0xc03111), false);
  assert.equal(isPi5(0x4000), false, 'old-style code');
});
