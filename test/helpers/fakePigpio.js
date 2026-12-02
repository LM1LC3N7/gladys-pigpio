// -----------------------------------------------------------------------------
// A fake pigpiod on a real loopback TCP socket, written from the official
// socket interface documentation: 16-byte requests and answers (cmd, p1, p2
// echoed, result in the fourth word, little endian), NOIB turning a socket
// into a notification stream of 12-byte reports, NB choosing the watched GPIO.
// Knobs: `latency` (ms before an answer), `silent` (no answer at all),
// `refuse` (gpio -> error code for WRITE/PWM), `hook(cmd, p1, p2, conn)`
// (returns a number, 'silent' or 'close' to override), `revision`.
// `writes` logs every WRITE/PWM in arrival order.
// -----------------------------------------------------------------------------

import net from 'node:net';

const CMD = {
  MODEG: 1,
  READ: 3,
  WRITE: 4,
  PWM: 5,
  BR1: 10,
  HWVER: 17,
  NB: 19,
  NC: 21,
  PRG: 22,
  PIGPV: 26,
  GDC: 83,
  NOIB: 99,
};

export async function startFakePigpio({ revision = 0xa02082, levels = {} } = {}) {
  const fake = {
    revision,
    version: 79,
    levels: new Map(Object.entries(levels).map(([g, l]) => [Number(g), l])),
    pwm: new Map(),
    range: 255,
    latency: 0,
    silent: false,
    refuse: new Map(),
    hook: undefined,
    writes: [],
    requests: [],
    connections: 0,
    open: 0,
    notifiers: new Map(),
    nextHandle: 0,
    seq: 0,
  };
  const sockets = new Set();
  const level = (g) => fake.levels.get(g) ?? 0;
  const bank = () => {
    let b = 0;
    for (const [g, l] of fake.levels) if (l && g < 32) b |= 1 << g;
    return b >>> 0;
  };
  const report = (flags = 0) => {
    for (const n of fake.notifiers.values()) {
      if (!n.mask || n.socket.destroyed) continue;
      const buf = Buffer.alloc(12);
      buf.writeUInt16LE(n.seq++ & 0xffff, 0);
      buf.writeUInt16LE(flags, 2);
      buf.writeUInt32LE(0, 4);
      buf.writeUInt32LE(flags ? 0 : bank(), 8);
      n.socket.write(buf);
    }
  };
  /** Sets a level as wiring would (an input changes): watched changes are reported. */
  fake.set = (g, l) => {
    const before = level(g);
    fake.levels.set(g, l);
    const watched = [...fake.notifiers.values()].some((n) => (n.mask >>> g) & 1);
    if (before !== l && watched) report();
  };
  fake.alive = () => report(1 << 6);
  fake.answer = (cmd, p1, p2) => {
    switch (cmd) {
      case CMD.HWVER:
        return fake.revision;
      case CMD.PIGPV:
        return fake.version;
      case CMD.BR1:
        return bank();
      case CMD.READ:
        return level(p1);
      case CMD.MODEG:
        return 1;
      case CMD.WRITE:
        if (fake.refuse.has(p1)) return fake.refuse.get(p1);
        fake.writes.push({ cmd: 'WRITE', gpio: p1, value: p2 });
        fake.pwm.delete(p1);
        fake.set(p1, p2);
        return 0;
      case CMD.PWM:
        if (fake.refuse.has(p1)) return fake.refuse.get(p1);
        fake.writes.push({ cmd: 'PWM', gpio: p1, value: p2 });
        fake.pwm.set(p1, p2);
        fake.set(p1, p2 > 0 ? 1 : 0);
        return 0;
      case CMD.PRG:
        return fake.range;
      case CMD.GDC:
        return fake.pwm.has(p1) ? fake.pwm.get(p1) : -92;
      case CMD.NB: {
        const n = fake.notifiers.get(p1);
        if (!n) return -25;
        n.mask = p2;
        return 0;
      }
      default:
        return -1;
    }
  };
  const server = net.createServer((socket) => {
    fake.connections += 1;
    fake.open += 1;
    sockets.add(socket);
    let buffer = Buffer.alloc(0);
    let handle;
    socket.on('error', () => {});
    socket.on('close', () => {
      fake.open -= 1;
      sockets.delete(socket);
      if (handle !== undefined) fake.notifiers.delete(handle);
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 16) {
        const cmd = buffer.readUInt32LE(0);
        const p1 = buffer.readUInt32LE(4);
        const p2 = buffer.readUInt32LE(8);
        buffer = buffer.subarray(16);
        fake.requests.push({ cmd, p1, p2 });
        const reply = () => {
          if (socket.destroyed) return;
          let res = fake.hook?.(cmd, p1, p2, socket);
          if (res === 'silent' || (fake.silent && res === undefined)) return;
          if (res === 'close') {
            socket.destroy();
            return;
          }
          if (res === undefined) {
            if (cmd === CMD.NOIB) {
              handle = fake.nextHandle++;
              fake.notifiers.set(handle, { socket, mask: 0, seq: 0 });
              res = handle;
            } else res = fake.answer(cmd, p1, p2);
          }
          const out = Buffer.alloc(16);
          out.writeUInt32LE(cmd, 0);
          out.writeUInt32LE(p1, 4);
          out.writeUInt32LE(p2, 8);
          out.writeInt32LE(res | 0, 12);
          if (res > 0x7fffffff) out.writeUInt32LE(res, 12);
          socket.write(out);
        };
        if (fake.latency) setTimeout(reply, fake.latency);
        else reply();
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.port = server.address().port;
  fake.host = `127.0.0.1:${fake.port}`;
  fake.writesOf = (g) => fake.writes.filter((w) => w.gpio === g);
  fake.close = async () => {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  };
  return fake;
}
