// One connection: answers exactly 16 bytes, echoed; anything else cuts it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Link } from '../src/link.js';
import { CMD } from '../src/protocol.js';
import { TIMINGS } from '../src/constants.js';

async function server(t, onData) {
  const sockets = new Set();
  const srv = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', (chunk) => onData(socket, chunk));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const link = new Link({
    host: { address: '127.0.0.1', port: srv.address().port },
    timers: globalThis,
    timings: TIMINGS,
  });
  // One cleanup, in order: the link, the server side sockets, the server.
  t.after(async () => {
    await link.close();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => srv.close(resolve));
  });
  await link.open();
  return link;
}

const echo = (chunk, res, extra = 0) => {
  const out = Buffer.alloc(16 + extra);
  chunk.copy(out, 0, 0, 12);
  out.writeInt32LE(res, 12);
  return out;
};

test('an answer of 17 bytes is cut before it is used', async (t) => {
  const link = await server(t, (socket, chunk) => socket.write(echo(chunk, 1, 1)));
  await assert.rejects(link.ask(CMD.READ, 17), {
    kind: 'protocol',
    sent: true,
    reason: 'oversize',
  });
});

test('an answer that is not the echo of the request is refused', async (t) => {
  const link = await server(t, (socket, chunk) => {
    const out = echo(chunk, 1);
    out.writeUInt32LE(18, 4);
    socket.write(out);
  });
  await assert.rejects(link.ask(CMD.READ, 17), { kind: 'protocol' });
});

test('a negative result is a device error; answers split in pieces are joined', async (t) => {
  const link = await server(t, (socket, chunk) => {
    const out = echo(chunk, chunk.readUInt32LE(0) === CMD.WRITE ? -41 : 1);
    socket.write(out.subarray(0, 5));
    setTimeout(() => socket.write(out.subarray(5)), 5);
  });
  assert.equal(await link.ask(CMD.READ, 17), 1);
  await assert.rejects(link.ask(CMD.WRITE, 17, 1), { kind: 'device', code: -41, sent: true });
});

test('beforeSend refusing: nothing written, "not sent"', async (t) => {
  let received = 0;
  const link = await server(t, () => (received += 1));
  await assert.rejects(
    link.ask(CMD.WRITE, 17, 1, {
      beforeSend: () => {
        throw new Error('no');
      },
    }),
    { kind: 'notSent', sent: false },
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(received, 0);
});
