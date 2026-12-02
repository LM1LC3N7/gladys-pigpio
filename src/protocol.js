// -----------------------------------------------------------------------------
// The pigpio socket interface (pure), from the official documentation
// "pigpio socket interface" (abyz.me.uk/rpi/pigpio/sif.html) and the C
// interface (cif.html): a request is 16 bytes, four 32-bit words cmd, p1, p2,
// p3 (p3: length of an extension, 0 here: no command used takes one); the
// answer echoes cmd, p1, p2 and puts the result in the fourth word, signed
// (negative = error) except for BR1, HWVER, PIGPV (unsigned, never fail).
// Little endian, the byte order of the Raspberry Pi.
// A notification socket (NOIB) then sends 12-byte reports: seqno (16 bits),
// flags (16 bits), tick (32 bits), level (32 bits, GPIO 0-31).
// -----------------------------------------------------------------------------

export const CMD = Object.freeze({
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
});

const UNSIGNED = new Set([CMD.BR1, CMD.HWVER, CMD.PIGPV]);

/** MODEG: 0 input, 1 output, 2-7 ALT (a function of the system: UART, I2C, SPI, PCM...). */
export const MODE = Object.freeze({ INPUT: 0, OUTPUT: 1 });

/** Report flags (cif.html, gpioNotifyOpen): bits 5, 6, 7. */
export const FLAGS = Object.freeze({ WDOG: 1 << 5, ALIVE: 1 << 6, EVENT: 1 << 7 });

export const ERRORS = Object.freeze({
  BAD_USER_GPIO: -2,
  BAD_GPIO: -3,
  BAD_MODE: -4,
  BAD_LEVEL: -5,
  BAD_DUTYCYCLE: -8,
  NO_HANDLE: -24,
  BAD_HANDLE: -25,
  NOT_PERMITTED: -41,
  SOME_PERMITTED: -42,
  NOT_PWM_GPIO: -92,
});

export const REQUEST_BYTES = 16;
export const REPORT_BYTES = 12;

const u32 = (n) => n >>> 0;

/** The 16 bytes of a request without extension. */
export function encode(cmd, p1 = 0, p2 = 0) {
  const buffer = Buffer.alloc(REQUEST_BYTES);
  buffer.writeUInt32LE(u32(cmd), 0);
  buffer.writeUInt32LE(u32(p1), 4);
  buffer.writeUInt32LE(u32(p2), 8);
  buffer.writeUInt32LE(0, 12);
  return buffer;
}

/**
 * The answer to (cmd, p1, p2), or undefined when the 16 bytes are not its echo.
 * -> { res } (a number: signed, or unsigned for BR1/HWVER/PIGPV).
 */
export function decodeAnswer(buffer, cmd, p1 = 0, p2 = 0) {
  if (!Buffer.isBuffer(buffer) || buffer.length !== REQUEST_BYTES) return undefined;
  if (buffer.readUInt32LE(0) !== u32(cmd)) return undefined;
  if (buffer.readUInt32LE(4) !== u32(p1) || buffer.readUInt32LE(8) !== u32(p2)) return undefined;
  const res = UNSIGNED.has(cmd) ? buffer.readUInt32LE(12) : buffer.readInt32LE(12);
  return { res };
}

/** One 12-byte report -> { seqno, flags, tick, level }. */
export function decodeReport(buffer, offset = 0) {
  return {
    seqno: buffer.readUInt16LE(offset),
    flags: buffer.readUInt16LE(offset + 2),
    tick: buffer.readUInt32LE(offset + 4),
    level: buffer.readUInt32LE(offset + 8),
  };
}

/** A report that carries the levels (no event, no watchdog, no alive flag). */
export const isLevelReport = (report) =>
  (report.flags & (FLAGS.EVENT | FLAGS.WDOG | FLAGS.ALIVE)) === 0;

/** Level of one GPIO (0-31) in a bank word. */
export const bit = (bank, gpio) => (bank >>> gpio) & 1;

/** The bit mask of a list of GPIO (0-31). */
export const maskOf = (gpios) => gpios.reduce((mask, g) => (mask | (1 << g)) >>> 0, 0);

/** HWVER (revision code) as Raspberry Pi documents it: hexadecimal. */
export const revisionText = (n) => (Number.isInteger(n) ? n.toString(16).padStart(4, '0') : '');

/**
 * The new-style revision code says the SoC (bits 12-15): 4 = BCM2712, the
 * Raspberry Pi 5, which pigpio does not drive.
 */
export function isPi5(revision) {
  if (!Number.isInteger(revision) || !(revision & (1 << 23))) return false;
  return ((revision >>> 12) & 0xf) === 4;
}
