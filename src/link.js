// -----------------------------------------------------------------------------
// One TCP connection to pigpiod, for one job: opened, a few requests one at a
// time (never pipelined), then closed. pigpiod serves several clients at once,
// so an off opens its own connection and never waits behind a reading.
// An answer is exactly 16 bytes and must echo the request: a byte nobody asked
// for, a 17th byte or another echo cuts the connection. Every wait is bounded.
//
// `ask()` rejects with a LinkError whose `sent` says whether the request left
// (false: nothing was written; true: written, its outcome unknown).
// -----------------------------------------------------------------------------

import net from 'node:net';
import { LIMITS } from './constants.js';
import { decodeAnswer, encode, REQUEST_BYTES } from './protocol.js';

export class LinkError extends Error {
  /**
   * kind: 'unreachable' | 'timeout' | 'device' (negative result, `code`) |
   * 'closed' | 'cut' | 'protocol' | 'notSent' (beforeSend said no, `reason`)
   */
  constructor(kind, { sent = false, code, reason } = {}) {
    super(kind === 'device' ? `pigpio error ${code}` : kind);
    this.kind = kind;
    this.sent = sent;
    this.code = code;
    this.reason = reason;
  }
}

export class Link {
  constructor({ host, timers, connect = net.connect, timings }) {
    this.host = host;
    this.timers = timers;
    this.connectFn = connect;
    this.timings = timings;
    this.socket = undefined;
    this.buffer = Buffer.alloc(0);
    this.waiter = undefined;
    this.closed = false;
    this.closedPromise = Promise.resolve();
    this.failure = undefined;
  }

  /** Opens the connection within `ms`. */
  open(ms = this.timings.connectTimeout) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = this.connectFn({ host: this.host.address, port: this.host.port });
      this.socket = socket;
      socket.setNoDelay?.(true);
      let markClosed;
      this.closedPromise = new Promise((r) => (markClosed = r));
      const timer = this.timers.setTimeout(() => {
        if (settled) return;
        settled = true;
        this.destroy();
        reject(new LinkError('unreachable'));
      }, ms);
      socket.once('connect', () => {
        if (settled) return;
        settled = true;
        this.timers.clearTimeout(timer);
        resolve();
      });
      socket.on('data', (chunk) => this.onData(chunk));
      socket.on('error', () => {});
      socket.once('close', () => {
        this.closed = true;
        markClosed();
        if (!settled) {
          settled = true;
          this.timers.clearTimeout(timer);
          reject(new LinkError('unreachable'));
        }
        this.fail(this.failure ?? new LinkError('closed', { sent: true }));
      });
    });
  }

  onData(chunk) {
    const waiter = this.waiter;
    if (!waiter || this.buffer.length + chunk.length > LIMITS.answerBytes) {
      // Bytes nobody asked for, or more than one answer: not pigpiod, or lost.
      const reason = waiter ? 'oversize' : 'unasked';
      this.failure = new LinkError('protocol', { sent: true, reason });
      this.destroy();
      return;
    }
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length < REQUEST_BYTES) return;
    const answer = decodeAnswer(this.buffer, waiter.cmd, waiter.p1, waiter.p2);
    this.buffer = Buffer.alloc(0);
    if (!answer) {
      this.failure = new LinkError('protocol', { sent: true });
      this.destroy();
      return;
    }
    if (answer.res < 0) {
      this.settle(waiter, new LinkError('device', { sent: true, code: answer.res }));
    } else {
      this.settle(waiter, undefined, answer.res);
    }
  }

  settle(waiter, error, value) {
    if (this.waiter !== waiter) return;
    this.waiter = undefined;
    this.timers.clearTimeout(waiter.timer);
    if (error) waiter.reject(error);
    else waiter.resolve(value);
  }

  fail(error) {
    if (this.waiter) this.settle(this.waiter, error);
  }

  /**
   * Sends (cmd, p1, p2) and resolves with the result (>= 0). A negative result
   * rejects with kind 'device'. `beforeSend()`, run right before the first
   * byte, may throw to send nothing.
   */
  ask(cmd, p1 = 0, p2 = 0, { timeout = this.timings.answerTimeout, beforeSend } = {}) {
    if (this.waiter) return Promise.reject(new LinkError('notSent', { reason: 'busy' }));
    if (this.closed || !this.socket || this.socket.destroyed) {
      return Promise.reject(this.failure ?? new LinkError('closed'));
    }
    return new Promise((resolve, reject) => {
      if (beforeSend) {
        try {
          beforeSend();
        } catch (err) {
          reject(err instanceof LinkError ? err : new LinkError('notSent', { reason: err }));
          return;
        }
      }
      const waiter = { cmd, p1, p2, resolve, reject };
      waiter.timer = this.timers.setTimeout(
        () => this.settle(waiter, new LinkError('timeout', { sent: true })),
        Math.max(1, timeout),
      );
      this.waiter = waiter;
      this.socket.write(encode(cmd, p1, p2));
    });
  }

  /** Cuts the connection; the request under way rejects with `cut`. */
  cut() {
    this.failure = new LinkError('cut', { sent: true });
    this.destroy();
  }

  destroy() {
    this.socket?.destroy();
  }

  /** Cuts with a reset (RST): bytes still queued for pigpiod are dropped, never applied later. */
  reset() {
    this.failure ??= new LinkError('cut', { sent: true });
    const socket = this.socket;
    if (!socket || socket.destroyed) return;
    try {
      if (typeof socket.resetAndDestroy === 'function') socket.resetAndDestroy();
      else socket.destroy();
    } catch {
      socket.destroy();
    }
  }

  /** Closes and waits (bounded) for the end of the connection. */
  async close(ms = this.timings.closeWait) {
    if (!this.socket) return;
    this.socket.destroy();
    if (this.closed) return;
    let timer;
    await Promise.race([
      this.closedPromise,
      new Promise((resolve) => (timer = this.timers.setTimeout(resolve, ms))),
    ]);
    this.timers.clearTimeout(timer);
  }
}
