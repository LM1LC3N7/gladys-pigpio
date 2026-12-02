// -----------------------------------------------------------------------------
// Generates cover.png (800×534, the store size): a dark-to-green gradient, a
// small board with its 2×20 GPIO header, wires going to an input button, a
// lamp and a relay contact. Plain Node (zlib), no dependency (from
// gladys-global-cache).
// Run: npm run cover
// -----------------------------------------------------------------------------

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const WIDTH = 800;
const HEIGHT = 534;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const smooth = (edge, distance) => Math.min(1, Math.max(0, edge - distance + 0.5));

const DARK = [12, 22, 30];
const GREEN = [24, 110, 80];
const BOARD = [40, 150, 100];
const WHITE = [255, 255, 255];
const GOLD = [235, 190, 80];
const LAMP = [255, 220, 120];

/** Distance to the border of a rounded rectangle (negative inside). */
function roundedBox(x, y, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(x - cx) - halfW + radius;
  const qy = Math.abs(y - cy) - halfH + radius;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

/** Distance to a segment. */
function segment(x, y, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function pixel(x, y) {
  let color = mix(DARK, GREEN, (x / WIDTH) * 0.5 + (y / HEIGHT) * 0.3);
  // The board and its header: 2 rows of 20 gold pins.
  color = mix(color, BOARD, smooth(1, roundedBox(x, y, 250, 267, 170, 115, 16)));
  color = mix(color, DARK, smooth(1, roundedBox(x, y, 250, 175, 150, 18, 4)) * 0.8);
  for (let i = 0; i < 20; i += 1) {
    for (const row of [168, 182]) {
      color = mix(color, GOLD, smooth(1, Math.hypot(x - (110 + i * 14.7), y - row) - 4));
    }
  }
  color = mix(color, DARK, smooth(1, roundedBox(x, y, 220, 290, 50, 50, 6)) * 0.7);
  // Wires from three pins.
  for (const [px, ty] of [
    [345, 130],
    [374, 267],
    [404, 400],
  ]) {
    color = mix(color, WHITE, smooth(2, segment(x, y, px, 168, 470, ty)) * 0.9);
    color = mix(color, WHITE, smooth(2, segment(x, y, 470, ty, 560, ty)) * 0.9);
  }
  // An input push button, a lamp, a relay contact.
  color = mix(color, WHITE, smooth(4, Math.abs(Math.hypot(x - 600, y - 130) - 34)));
  color = mix(color, WHITE, smooth(1, Math.hypot(x - 600, y - 130) - 18) * 0.9);
  color = mix(color, LAMP, smooth(1, Math.hypot(x - 600, y - 260) - 34));
  color = mix(color, WHITE, smooth(1, roundedBox(x, y, 600, 310, 16, 12, 3)));
  color = mix(color, WHITE, smooth(1, Math.hypot(x - 570, y - 400) - 10));
  color = mix(color, WHITE, smooth(1, Math.hypot(x - 680, y - 400) - 10));
  color = mix(color, WHITE, smooth(3, segment(x, y, 570, 400, 665, 365)));
  return color;
}

const raw = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  const row = y * (WIDTH * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < WIDTH; x += 1) {
    const [r, g, b] = pixel(x, y);
    raw.set([r, g, b], row + 1 + x * 3);
  }
}

const header = Buffer.alloc(13);
header.writeUInt32BE(WIDTH, 0);
header.writeUInt32BE(HEIGHT, 4);
header[8] = 8; // bit depth
header[9] = 2; // RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(new URL('../cover.png', import.meta.url), png);
console.log(`cover.png: ${WIDTH}×${HEIGHT}, ${png.length} bytes`);
