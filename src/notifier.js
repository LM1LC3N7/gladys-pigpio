// -----------------------------------------------------------------------------
// The notification socket of pigpiod (NOIB): one long-lived connection that
// answers NOIB with a handle, then sends 12-byte reports (levels of GPIO
// 0-31 at each change of a GPIO the handle watches, an "alive" report every
// minute without events). The watched GPIO are set by NB on a command
// connection (src/app.js). Silent longer than TIMINGS.notifyIdle, a short or
// wrong answer to NOIB: closed, and the Pi job opens a new one.
// -----------------------------------------------------------------------------

import net from 'node:net';
import {
  CMD,
  decodeAnswer,
  decodeReport,
  encode,
  REPORT_BYTES,
  REQUEST_BYTES,
} from './protocol.js';

export class Notifier {
  constructor({ host, timers, connect = net.connect, timings, onReport, onEnd }) {
    this.host = host;
    this.timers = timers;
    this.connectFn = connect;
    this.timings = timings;
    this.onReport = onReport;
    this.onEnd = onEnd;
    this.socket = undefined;
    this.handle = undefined;
    this.buffer = Buffer.alloc(0);
    this.ended = false;
    this.idleTimer = undefined;
  }

  /** Opens the socket and gets a handle, within the connect + answer bounds. */
  open() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        this.timers.clearTimeout(timer);
        if (err) {
          this.end();
          reject(err);
        } else resolve(this.handle);
      };
      const timer = this.timers.setTimeout(
        () => done(new Error('notify timeout')),
        this.timings.connectTimeout + this.timings.answerTimeout,
      );
      const socket = this.connectFn({ host: this.host.address, port: this.host.port });
      this.socket = socket;
      socket.setNoDelay?.(true);
      socket.once('connect', () => socket.write(encode(CMD.NOIB)));
      socket.on('error', () => {});
      socket.once('close', () => {
        done(new Error('notify closed'));
        this.end();
      });
      socket.on('data', (chunk) => {
        if (this.ended) return;
        this.buffer = Buffer.concat([this.buffer, chunk]);
        if (this.handle === undefined) {
          if (this.buffer.length < REQUEST_BYTES) return;
          const answer = decodeAnswer(this.buffer.subarray(0, REQUEST_BYTES), CMD.NOIB);
          if (!answer || answer.res < 0) {
            done(new Error('notify refused'));
            return;
          }
          this.handle = answer.res;
          this.buffer = this.buffer.subarray(REQUEST_BYTES);
          this.armIdle();
          done();
        }
        this.armIdle();
        this.drain();
      });
    });
  }

  drain() {
    let offset = 0;
    while (!this.ended && this.buffer.length - offset >= REPORT_BYTES) {
      const report = decodeReport(this.buffer, offset);
      offset += REPORT_BYTES;
      try {
        this.onReport?.(report);
      } catch {
        // A report the app cannot use never stops the stream.
      }
    }
    this.buffer = Buffer.from(this.buffer.subarray(offset));
  }

  armIdle() {
    this.timers.clearTimeout(this.idleTimer);
    this.idleTimer = this.timers.setTimeout(() => this.end(), this.timings.notifyIdle);
  }

  get alive() {
    return !this.ended && this.handle !== undefined;
  }

  /** Closes for good (the handle dies with the socket on the pigpiod side). */
  end() {
    if (this.ended) return;
    this.ended = true;
    this.timers.clearTimeout(this.idleTimer);
    this.socket?.destroy();
    this.onEnd?.();
  }
}
