// -----------------------------------------------------------------------------
// PigpioApp: one Raspberry Pi running pigpiod, its configuration, readings,
// input notifications, commands and the offs still owed (/data).
//
// Connections: pigpiod serves several clients at once, so every job opens its
// own short connection (a reading, a command, an off) and closes it; the
// input notifications keep one long-lived socket (src/notifier.js). A
// reading never delays a command and a command never delays an off.
//
// Safety (TODO.md "Decisions"):
//   - a GPIO not listed in the configuration is never written, not even off;
//     inputs are only read (no mode, no pull-up written);
//   - "on" (switch on, PWM above 0, pulse) needs the option "Allow the
//     outputs", read again right before the bytes leave, the identity read
//     again on the same connection, and the per-GPIO off number unchanged;
//   - "off" (switch 0, PWM 0, the "off" button, the end of a pulse) needs no
//     option, no identity, no configuration (device params), no reading; it is
//     written at once on its own connection, written again after an "on" that
//     was in flight, read back, tried again within 250 ms, then owed (memory
//     and /data) and sent again on its own timer, at every reading and at
//     every start, without end;
//   - a pulse writes its off in /data before its first byte (not written =
//     nothing sent); the module ends the pulse itself.
// -----------------------------------------------------------------------------

import { normalizeConfig, parseHost } from './config.js';
import { LIMITS, TIMINGS, featureKey } from './constants.js';
import {
  buildDevice,
  createdRevision,
  deviceId,
  deviceOutputs,
  parseFeatureId,
} from './devices.js';
import { RateLimiter } from './events.js';
import { T, join, pick } from './i18n.js';
import { Link, LinkError } from './link.js';
import { Notifier } from './notifier.js';
import { CMD, ERRORS, MODE, bit, isLevelReport, isPi5, maskOf, revisionText } from './protocol.js';
import { FileStore, offKey } from './store.js';

export class CommandError extends Error {
  constructor(text) {
    super(text.en);
    this.text = text;
  }
}

const notSent = (text) => {
  throw new LinkError('notSent', { reason: new CommandError(text) });
};

/** A promise and its resolver. */
function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

const isInt = (value) =>
  (typeof value === 'number' && Number.isInteger(value)) ||
  (typeof value === 'string' && /^\d{1,3}$/.test(value));

export class PigpioApp {
  constructor({
    gladys,
    logger,
    store = new FileStore(),
    timers = globalThis,
    now = Date.now,
    monotonic = () => performance.now(),
    timings = {},
    connect,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.store = store;
    this.timers = timers;
    this.now = now;
    this.monotonic = monotonic;
    this.timings = { ...TIMINGS, ...timings };
    this.connect = connect;
    this.config = undefined;
    this.run = 0;
    /** Last reading: { revision, version, state: 'ok'|'other'|'new'|'pi5'|'unreachable'|'protocol' }. */
    this.info = undefined;
    this.lastRead = undefined;
    this.reading = undefined;
    this.pollTimer = undefined;
    this.notifier = undefined;
    this.notifyState = 'off';
    /** gpio -> text of the last off given up without a WRITE (shown in the status until the next off or start). */
    this.abandonedNotes = new Map();
    /** Offs owed: key -> { host, gpio, level, at, holdUntil, attempt, timer, sending }. */
    this.owed = new Map();
    this.storeState = 'unknown';
    this.dataTimer = undefined;
    /** Per GPIO key: a number bumped at every off (pending "on" commands check it). */
    this.offNumbers = new Map();
    /** Per GPIO key: the answer of an "on" whose bytes left. */
    this.inflight = new Map();
    /** Per GPIO key: the chain of its commands (one at a time per GPIO). */
    this.chains = new Map();
    this.waiting = 0;
    this.pulses = new Map();
    this.published = new Map();
    this.pending = new Map();
    this.lastPublish = new Map();
    this.flushTimer = undefined;
    this.stateLimiter = new RateLimiter(LIMITS.statesPerMinute);
    this.lastStatus = undefined;
    this.statusQueued = false;
    this.stopping = false;
    this.stopped = false;
  }

  mono() {
    return this.monotonic();
  }

  link(host) {
    return new Link({
      host,
      timers: this.timers,
      timings: this.timings,
      ...(this.connect ? { connect: this.connect } : {}),
    });
  }

  // --- /data and the offs owed ---------------------------------------------------

  /** At start, before the configuration: the offs kept in /data go at once. */
  async boot() {
    await this.loadStore();
  }

  /** One read of /data at a time. */
  loadStore() {
    if (!this.loading) {
      this.loading = this.loadOnce().finally(() => {
        this.loading = undefined;
      });
    }
    return this.loading;
  }

  async loadOnce() {
    const { data, state } = await this.store.load();
    if (this.stopped) return;
    this.storeState = state;
    this.timers.clearTimeout(this.dataTimer);
    if (state === 'unreadable') {
      this.dataTimer = this.timers.setTimeout(() => this.loadStore(), this.timings.dataRetry);
      this.refreshStatus();
      return;
    }
    let added = false;
    for (const [key, entry] of Object.entries(data.offs)) {
      if (this.owed.has(key)) continue;
      const host = parseHost(entry.host);
      this.owed.set(key, {
        host,
        gpio: entry.gpio,
        level: entry.level,
        at: entry.at,
        holdUntil: 0,
        attempt: 0,
      });
      added = true;
    }
    // Offs owed while /data was unreadable are written now.
    if (this.owed.size) this.persist();
    if (added) this.logger.info(`${this.owed.size} off(s) kept in /data: sent now`);
    for (const entry of this.owed.values()) {
      if (!entry.holdUntil && !entry.sending) this.sendOwed(entry);
    }
    this.refreshStatus();
  }

  /** Writes the offs owed; false when not written (an unreadable file is never overwritten). */
  persist() {
    if (this.storeState === 'unreadable' || this.storeState === 'unknown') {
      return Promise.resolve(false);
    }
    const offs = {};
    for (const [key, e] of this.owed) {
      offs[key] = { host: e.host.key, gpio: e.gpio, level: e.level, at: e.at };
    }
    return this.store.save({ offs }).catch(() => false);
  }

  /** persist(), bounded: a stuck disk is "not written". */
  persistWithin(ms) {
    let timer;
    return Promise.race([
      this.persist(),
      new Promise((resolve) => (timer = this.timers.setTimeout(() => resolve(false), ms))),
    ]).finally(() => this.timers.clearTimeout(timer));
  }

  offNumber(key) {
    return this.offNumbers.get(key) ?? 0;
  }

  /**
   * Turns a GPIO off (protective): never refused by the option, the identity
   * or the configuration. -> a text { fr, en }, within `deadline` (monotonic).
   */
  async off(host, gpio, level, deadline) {
    const key = offKey(host.key, gpio);
    this.offNumbers.set(key, this.offNumber(key) + 1);
    const pulse = this.pulses.get(key);
    if (pulse) {
      this.timers.clearTimeout(pulse);
      this.pulses.delete(key);
    }
    this.abandonedNotes.delete(gpio);
    let entry = this.owed.get(key);
    if (!entry) {
      entry = { host, gpio, level, at: this.now(), holdUntil: 0, attempt: 0 };
      this.owed.set(key, entry);
    } else {
      entry.level = level;
      entry.holdUntil = 0;
      // A follow-up read becomes an off written again.
      entry.check = false;
    }
    this.persist();
    this.refreshStatus();
    const result = this.sendOwed(entry);
    let timer;
    const late = new Promise(
      (resolve) =>
        (timer = this.timers.setTimeout(
          () => resolve('late'),
          Math.max(0, deadline - this.mono()),
        )),
    );
    const outcome = await Promise.race([result, late]);
    this.timers.clearTimeout(timer);
    if (outcome === 'confirmed') return T.offDone;
    if (outcome === 'notSent') return T.offNotSent;
    if (outcome === 'dropped') return T.notListed;
    if (outcome === 'abandoned')
      return T.offAbandoned(entry.gpio, entry.abandoned ?? T.inputReason);
    return T.offSent;
  }

  /** Sends an owed off (joins the attempt under way). -> 'confirmed' | 'sent' | 'notSent'. */
  sendOwed(entry) {
    if (entry.sending) return entry.sending;
    if (!this.reconcile(entry)) return Promise.resolve('dropped');
    const key = offKey(entry.host.key, entry.gpio);
    this.timers.clearTimeout(entry.timer);
    entry.sending = (async () => {
      const start = this.mono();
      let outcome = 'notSent';
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (this.owed.get(key) !== entry) return 'superseded';
        const result = await this.attemptOff(entry);
        if (result === 'confirmed') {
          outcome = result;
          break;
        }
        if (result === 'sent' || result === 'contradicted') outcome = 'sent';
        if (result === 'superseded' || result === 'abandoned') return result;
        if (this.mono() - start >= this.timings.offBudget) break;
      }
      return outcome;
    })().then((outcome) => {
      entry.sending = undefined;
      if (this.owed.get(key) !== entry) return outcome;
      if (outcome === 'confirmed' && entry.followUps?.length) {
        // An "on" that never answered may still land: read again later, written again if contradicted.
        const wait = entry.followUps.shift();
        entry.check = true;
        entry.attempt = 0;
        if (!this.stopped) {
          entry.timer = this.timers.setTimeout(() => {
            if (this.owed.get(key) === entry && !entry.holdUntil) this.sendOwed(entry);
          }, wait);
        }
        this.logger.info(
          `GPIO ${entry.gpio} of ${entry.host.key}: off confirmed, read again in ${wait} ms (an "on" never answered)`,
        );
      } else if (outcome === 'confirmed') {
        this.owed.delete(key);
        this.persist();
        this.logger.info(`GPIO ${entry.gpio} of ${entry.host.key}: off confirmed`);
      } else if (!this.stopped) {
        const wait =
          this.timings.offRetry[Math.min(entry.attempt, this.timings.offRetry.length - 1)];
        entry.attempt += 1;
        entry.timer = this.timers.setTimeout(() => {
          if (this.owed.get(key) === entry && !entry.holdUntil) this.sendOwed(entry);
        }, wait);
        this.logger.warn(
          `GPIO ${entry.gpio} of ${entry.host.key}: off not confirmed, again in ${wait} ms`,
        );
      }
      this.refreshStatus();
      return outcome;
    });
    return entry.sending;
  }

  /**
   * An off owed to the configured Pi follows the configuration as it is now:
   * a GPIO now listed as an input is never written (the off is dropped), an
   * output gets the off level of its "active low" now; a GPIO in no list keeps
   * its off. The off of a pulse of this process keeps its level (the inverse of
   * the byte it wrote). -> false when dropped.
   */
  reconcile(entry) {
    const config = this.config;
    if (!config?.host || config.problem || entry.ownPulse) return true;
    if (entry.host.key !== config.host.key) return true;
    const key = offKey(entry.host.key, entry.gpio);
    if (config.inputs.includes(entry.gpio)) {
      this.timers.clearTimeout(entry.timer);
      if (this.owed.get(key) === entry) {
        this.owed.delete(key);
        this.persist();
        this.refreshStatus();
        this.logger.warn(
          `GPIO ${entry.gpio} of ${entry.host.key}: now an input, the off owed is dropped (never written)`,
        );
      }
      return false;
    }
    const out = config.outputs.get(entry.gpio);
    const level = out?.activeLow ? 1 : 0;
    if (out && entry.level !== level) {
      entry.level = level;
      this.persist();
      this.logger.warn(
        `GPIO ${entry.gpio} of ${entry.host.key}: off level now ${level} (active low changed)`,
      );
    }
    return true;
  }

  /** The configuration of the Pi of this entry, when it is in force (usable, same address). */
  configInForce(entry) {
    const config = this.config;
    if (!config?.host || config.problem || entry.host.key !== config.host.key) return undefined;
    return config;
  }

  /** An off given up without a WRITE (the GPIO is no longer a driven output): not owed, /data updated. */
  abandonOff(entry, key, text) {
    this.timers.clearTimeout(entry.timer);
    if (this.owed.get(key) === entry) {
      this.owed.delete(key);
      this.persist();
      this.logger.warn(
        `GPIO ${entry.gpio} of ${entry.host.key}: ${T.offAbandoned(entry.gpio, text).en}`,
      );
      entry.abandoned = text;
      this.abandonedNotes.set(entry.gpio, text);
      this.refreshStatus();
    }
    return 'abandoned';
  }

  /** One connection: WRITE off, again after an "on" in flight, then READ back. */
  async attemptOff(entry) {
    const key = offKey(entry.host.key, entry.gpio);
    const link = this.link(entry.host);
    let sent = false;
    const stillOwed = () => {
      if (this.owed.get(key) !== entry) throw new LinkError('notSent', { reason: 'superseded' });
      sent = true;
    };
    try {
      await link.open();
      if (entry.check) {
        // A follow-up: read first, written again only when contradicted.
        const level = await link.ask(CMD.READ, entry.gpio);
        if (level === entry.level) return 'confirmed';
      }
      // The mode is read before the first WRITE: a GPIO now held by a function of the system (ALT) is
      // never switched to output; an input is left alone only when the configuration in force no
      // longer lists it as an output; a failed reading never blocks the off.
      const mode = await link.ask(CMD.MODEG, entry.gpio).catch(() => undefined);
      if (mode > MODE.OUTPUT) return this.abandonOff(entry, key, T.altReason);
      const listed = this.configInForce(entry)?.outputs.has(entry.gpio);
      if (mode === MODE.INPUT && listed === false) {
        return this.abandonOff(entry, key, T.inputReason);
      }
      const inflight = this.inflight.get(key);
      await link.ask(CMD.WRITE, entry.gpio, entry.level, { beforeSend: stillOwed });
      if (inflight) {
        // An "on" left before this off: its bytes may reach pigpiod later.
        let timer;
        const answered = await Promise.race([
          inflight,
          new Promise(
            (r) => (timer = this.timers.setTimeout(() => r(false), this.timings.inflightWait)),
          ),
        ]);
        this.timers.clearTimeout(timer);
        // Never answered: it may still land after this off (follow-up reads).
        if (answered !== true) entry.followUps = [...this.timings.offFollowUps];
        await link.ask(CMD.WRITE, entry.gpio, entry.level, { beforeSend: stillOwed });
      }
      const level = await link.ask(CMD.READ, entry.gpio);
      return level === entry.level ? 'confirmed' : 'contradicted';
    } catch (err) {
      if (err?.reason === 'superseded') return 'superseded';
      return sent || err?.sent ? 'sent' : 'notSent';
    } finally {
      await link.close();
    }
  }

  // --- configuration -------------------------------------------------------------

  async start(raw) {
    if (this.stopped) return;
    const config = normalizeConfig(raw);
    const before = this.config;
    this.run += 1;
    this.config = config;
    this.abandonedNotes.clear();
    // The offs owed follow the configuration now (an input is never written).
    for (const entry of [...this.owed.values()]) this.reconcile(entry);
    // Fresh readings only from now on; status and Discovery published again.
    this.published.clear();
    this.lastStatus = undefined;
    if (before) this.discoveryChanged();
    this.pending.clear();
    if (this.storeState === 'unknown') this.loadStore().catch(() => {});
    const sameHost =
      before?.host?.key === config.host?.key && before?.host?.port === config.host?.port;
    const sameMask = before && maskOf(this.watched(before)) === maskOf(this.watched(config));
    if (!sameHost) {
      this.info = undefined;
      this.lastRead = undefined;
    }
    if (!sameHost || !sameMask) this.closeNotifier();
    if (!config.host || config.problem) {
      this.timers.clearTimeout(this.pollTimer);
      this.refreshStatus();
      return;
    }
    // A saved configuration or a reconnection reads nothing sooner.
    if (!sameHost || this.lastRead === undefined) this.schedule(0);
    else if (!this.pollTimer) this.schedule(this.dueIn(this.mono()));
    this.refreshStatus();
  }

  /** GPIO whose changes are notified: inputs, switch and pulse outputs (not PWM). */
  watched(config) {
    const list = [...config.inputs];
    for (const [g, out] of config.outputs) if (out.kind !== 'pwm') list.push(g);
    return list;
  }

  dueIn(mono) {
    if (this.lastRead === undefined) return 0;
    return Math.max(0, this.lastRead + this.config.pollMs - mono);
  }

  schedule(ms) {
    this.timers.clearTimeout(this.pollTimer);
    this.pollTimer = this.timers.setTimeout(() => {
      this.pollTimer = undefined;
      if (this.reading) {
        // A reading longer than the interval: the next one right after it, never two at once.
        const run = this.run;
        this.reading.finally(() => {
          if (run === this.run && !this.pollTimer && !this.stopping) this.schedule(0);
        });
        return;
      }
      this.read().catch((err) => this.logger.warn('Reading failed', err?.message));
    }, ms);
  }

  createdDevice() {
    if (!this.config?.host) return undefined;
    const id = deviceId(this.gladys, this.config.host.id);
    return (this.gladys.devices ?? []).find((d) => d.external_id === id);
  }

  // --- readings ------------------------------------------------------------------

  /** One reading (never two at once), then the next one from its start. */
  read() {
    if (this.reading) return this.reading;
    this.reading = this.readOnce().finally(() => {
      this.reading = undefined;
    });
    return this.reading;
  }

  async readOnce() {
    if (this.stopped || !this.config?.host || this.config.problem) return;
    const run = this.run;
    const config = this.config;
    const startedAt = this.mono();
    this.lastRead = startedAt;
    this.schedule(config.pollMs);
    const link = this.link(config.host);
    try {
      await link.open();
      const revision = await link.ask(CMD.HWVER);
      if (run !== this.run) return;
      const version =
        this.info?.revision === revision ? this.info.version : await link.ask(CMD.PIGPV);
      const state = this.identityOf(revision);
      this.info = { revision, version, state };
      if (state !== 'ok') {
        this.closeNotifier();
        return;
      }
      const bank = await link.ask(CMD.BR1);
      const pwm = [];
      for (const [gpio, out] of config.outputs) {
        if (out.kind !== 'pwm') continue;
        pwm.push({ gpio, percent: await this.readPwm(link, gpio, out, bank) });
      }
      if (run !== this.run) return;
      this.publishBank(bank);
      this.emit(
        pwm
          .filter((p) => p.percent !== undefined)
          .map((p) => [featureKey('pwm', p.gpio), p.percent]),
      );
      await this.ensureNotifier(link, config);
    } catch (err) {
      if (run !== this.run) return;
      const state = err?.kind === 'protocol' ? 'protocol' : 'unreachable';
      this.info = { ...(this.info ?? {}), state };
      this.logger.warn(`Reading of ${config.host.key} failed`, err?.message);
    } finally {
      await link.close();
      if (run === this.run) {
        this.refreshStatus();
        this.discoveryChanged();
      }
    }
    // A reading that reached the Pi sends again the offs owed to it.
    if (this.info?.state === 'ok' || this.info?.state === 'other' || this.info?.state === 'new') {
      for (const entry of this.owed.values()) {
        if (entry.host.key === config.host.key && !entry.holdUntil && !entry.sending) {
          this.sendOwed(entry);
        }
      }
    }
  }

  /** 'ok' | 'new' (no device yet) | 'other' | 'pi5'. */
  identityOf(revision) {
    if (isPi5(revision)) return 'pi5';
    const device = this.createdDevice();
    if (!device) return 'new';
    return createdRevision(device) === revisionText(revision) ? 'ok' : 'other';
  }

  /** The duty cycle in % of the configured range, or undefined (unreadable). */
  async readPwm(link, gpio, out, bank) {
    const activeLevel = out.activeLow ? 0 : 1;
    let range;
    try {
      range = await link.ask(CMD.PRG, gpio);
      const duty = await link.ask(CMD.GDC, gpio);
      if (!range) return undefined;
      const on = out.activeLow ? range - duty : duty;
      return Math.max(0, Math.min(100, Math.round((on * 100) / range)));
    } catch (err) {
      // Not running PWM: the plain level says 0 % or 100 %.
      if (err?.kind === 'device' && err.code === ERRORS.NOT_PWM_GPIO) {
        return bit(bank, gpio) === activeLevel ? 100 : 0;
      }
      if (err?.kind === 'device') return undefined;
      throw err;
    }
  }

  /** States of a level word (BR1 or a report), for the created device only. */
  publishBank(bank) {
    const config = this.config;
    if (!config || this.info?.state !== 'ok') return;
    const out = [];
    for (const g of config.inputs) out.push([featureKey('input', g), bit(bank, g)]);
    for (const [g, o] of config.outputs) {
      const on = bit(bank, g) === (o.activeLow ? 0 : 1) ? 1 : 0;
      if (o.kind === 'switch') out.push([featureKey('switch', g), on]);
      if (o.kind === 'pulse') out.push([featureKey('level', g), on]);
    }
    this.emit(out);
  }

  async ensureNotifier(link, config) {
    const watched = this.watched(config);
    if (!watched.length || this.notifier?.alive) return;
    this.closeNotifier();
    const run = this.run;
    const notifier = new Notifier({
      host: config.host,
      timers: this.timers,
      timings: this.timings,
      ...(this.connect ? { connect: this.connect } : {}),
      onReport: (report) => {
        if (this.notifier !== notifier || run !== this.run) return;
        if (isLevelReport(report)) this.publishBank(report.level);
      },
      onEnd: () => {
        if (this.notifier === notifier) {
          this.notifier = undefined;
          this.notifyState = 'down';
          this.refreshStatus();
        }
      },
    });
    this.notifier = notifier;
    try {
      const handle = await notifier.open();
      await link.ask(CMD.NB, handle, maskOf(watched));
      if (this.notifier === notifier) this.notifyState = 'ok';
    } catch (err) {
      if (this.notifier === notifier) this.closeNotifier();
      this.notifyState = 'down';
      this.logger.warn('Input notifications unavailable', err?.message);
    }
  }

  closeNotifier() {
    const notifier = this.notifier;
    this.notifier = undefined;
    this.notifyState = 'off';
    notifier?.end();
  }

  // --- publication ---------------------------------------------------------------

  /** [[featureKey, value]]: published on change, each feature at most every publishGap. */
  emit(pairs) {
    const device = this.createdDevice();
    if (!device || this.stopped) return;
    const ids = new Set((device.features ?? []).map((f) => f.external_id));
    for (const [key, value] of pairs) {
      const id = `${device.external_id}:${key}`;
      if (!ids.has(id)) continue;
      if (this.pending.has(id)) this.pending.set(id, value);
      else if (this.published.get(id) !== value) this.pending.set(id, value);
    }
    this.flush();
  }

  flush() {
    if (this.stopped) return;
    this.timers.clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const mono = this.mono();
    const out = [];
    let wait;
    for (const [id, value] of this.pending) {
      if (this.published.get(id) === value) {
        this.pending.delete(id);
        continue;
      }
      const last = this.lastPublish.get(id);
      if (last !== undefined && mono - last < this.timings.publishGap && mono >= last) {
        const left = last + this.timings.publishGap - mono;
        wait = wait === undefined ? left : Math.min(wait, left);
        continue;
      }
      if (!this.stateLimiter.take(mono)) {
        wait = 1000;
        break;
      }
      this.pending.delete(id);
      this.published.set(id, value);
      this.lastPublish.set(id, mono);
      out.push({ device_feature_external_id: id, state: value });
    }
    if (wait !== undefined) {
      this.flushTimer = this.timers.setTimeout(() => this.flush(), Math.max(1, Math.ceil(wait)));
    }
    for (let i = 0; i < out.length; i += 100) {
      const batch = out.slice(i, i + 100);
      this.gladys.publishStates(batch).catch((err) => {
        for (const s of batch) {
          if (this.published.get(s.device_feature_external_id) === s.state) {
            this.published.delete(s.device_feature_external_id);
          }
        }
        this.logger.warn('States not published', err?.message);
      });
    }
  }

  // --- Gladys events ---------------------------------------------------------------

  async scan() {
    if (this.stopped || !this.config?.host || this.config.problem) return;
    const devices = [];
    if (this.info?.revision !== undefined && this.info.state !== 'pi5') {
      devices.push(buildDevice(this.gladys, this.config, this.info, this.createdDevice()));
    }
    try {
      await this.gladys.publishDiscoveredDevices(devices);
    } catch (err) {
      this.logger.warn('Discovery not published', err?.message);
    }
  }

  discoveryChanged() {
    if (this.discoveryQueued) return;
    this.discoveryQueued = true;
    queueMicrotask(() => {
      this.discoveryQueued = false;
      this.scan();
    });
  }

  async deviceCreated() {
    // Identity seen again from the next reading; states from fresh readings only.
    if (this.info?.revision !== undefined && this.info.state !== 'unreachable') {
      this.info = { ...this.info, state: this.identityOf(this.info.revision) };
    }
    this.published.clear();
    this.pending.clear();
    this.refreshStatus();
  }

  async testConnection() {
    const language = this.config?.language;
    if (!this.config) return pick(T.configLoading, language);
    if (this.config.problem) return pick(T[this.config.problem], language);
    // Never faster than the interval: a reading younger than testGap is shown as is.
    if (this.lastRead === undefined || this.mono() - this.lastRead >= this.timings.testGap) {
      await this.read();
    }
    return pick(this.statusText().text, language);
  }

  // --- commands --------------------------------------------------------------------

  async setValue(device, feature, value) {
    const received = this.mono();
    const deadline = received + this.timings.commandBudget;
    const language = this.config?.language;
    const refuse = (text) => {
      throw new Error(pick(text, language));
    };
    const target = parseFeatureId(this.gladys, feature?.external_id);
    if (!target) refuse(T.unknownDevice);
    if (target.kind === 'input' || target.kind === 'level') refuse(T.readOnly);
    if (!isInt(value)) refuse(T.badValue);
    const n = Number(value);
    const max = target.kind === 'pwm' ? 100 : 1;
    if (n < 0 || n > max) refuse(T.badValue);
    if ((target.kind === 'pulse' || target.kind === 'release') && n !== 1) refuse(T.badValue);
    const isOff =
      target.kind === 'release' || ((target.kind === 'switch' || target.kind === 'pwm') && n === 0);

    if (isOff) {
      // Protective: the configuration if read, else the params of the device.
      const role = target.kind === 'release' ? 'pulse' : target.kind;
      let host;
      let activeLow;
      // A configuration not read, or with no usable address or another problem: the device params.
      const usable = this.config?.host && !this.config.problem;
      if (usable && this.config.host.id === target.hostId) {
        const out = this.config.outputs.get(target.gpio);
        if (!out || out.kind !== role) refuse(T.notListed);
        host = this.config.host;
        activeLow = out.activeLow;
      } else if (!usable) {
        const params = deviceOutputs(device);
        host = parseHost(params.address);
        if (!host || host.id !== target.hostId) refuse(T.unknownDevice);
        if (params.outputs && params.outputs.get(target.gpio) !== role) refuse(T.notListed);
        activeLow = params.activeLow.includes(target.gpio);
      } else refuse(T.unknownDevice);
      const text = await this.off(host, target.gpio, activeLow ? 1 : 0, deadline);
      this.logger.info(`GPIO ${target.gpio} of ${host.key}: ${text.en}`);
      return pick(text, language);
    }

    if (!this.config) refuse(T.configLoading);
    if (!this.config.host || this.config.host.id !== target.hostId) refuse(T.unknownDevice);
    if (this.stopping || this.stopped) refuse(T.stopping);
    if (!this.config.allowOutputs) refuse(T.outputsOff);
    const out = this.config.outputs.get(target.gpio);
    if (!out || out.kind !== (target.kind === 'pulse' ? 'pulse' : target.kind)) refuse(T.notListed);
    try {
      const text = await this.command(target.kind, target.gpio, out, n, deadline);
      this.logger.info(`GPIO ${target.gpio} of ${this.config.host.key}: ${text.en}`);
      return pick(text, language);
    } catch (err) {
      const text = err instanceof CommandError ? err.text : T.sentUnconfirmed;
      this.logger.warn(`GPIO ${target.gpio}: ${text.en}`);
      refuse(text);
    }
  }

  /**
   * An "on" command, one at a time per GPIO, answered within `deadline`.
   * -> text; throws a CommandError (nothing sent, or an error after sending).
   */
  command(kind, gpio, out, value, deadline) {
    if (this.waiting >= LIMITS.queue) throw new CommandError(T.busy);
    const host = this.config.host;
    const key = offKey(host.key, gpio);
    const number = this.offNumber(key);
    const job = { sent: false, dropped: false };
    this.waiting += 1;
    const previous = this.chains.get(key) ?? Promise.resolve();
    const run = previous.then(() =>
      job.dropped
        ? undefined
        : this.runCommand(job, kind, host, gpio, out, value, number, deadline),
    );
    const tail = run
      .catch(() => {})
      .finally(() => {
        this.waiting -= 1;
        if (this.chains.get(key) === tail) this.chains.delete(key);
      });
    this.chains.set(key, tail);
    let timer;
    const late = new Promise((resolve, reject) => {
      timer = this.timers.setTimeout(
        () => {
          job.dropped = true;
          if (job.sent) resolve(T.sentUnconfirmed);
          else reject(new CommandError(T.noTime));
        },
        Math.max(0, deadline - this.mono()),
      );
    });
    return Promise.race([run, late]).finally(() => this.timers.clearTimeout(timer));
  }

  async runCommand(job, kind, host, gpio, out, value, number, deadline) {
    const key = offKey(host.key, gpio);
    const activeLevel = out.activeLow ? 0 : 1;
    // An off being sent for this GPIO goes first: an older off never lands after this "on".
    const owedBefore = this.owed.get(key);
    if (owedBefore?.sending) await owedBefore.sending;
    const link = this.link(host);
    let answered;
    let pulseEntry;
    const guard = () => {
      if (job.dropped) notSent(T.noTime);
      if (this.stopping || this.stopped) notSent(T.stopping);
      if (!this.config?.allowOutputs) notSent(T.outputsOff);
      const now = this.config.outputs.get(gpio);
      if (
        this.config.host?.key !== host.key ||
        now?.kind !== out.kind ||
        now.activeLow !== out.activeLow
      ) {
        notSent(T.notListed);
      }
      if (this.offNumber(key) !== number) notSent(T.cancelledByOff);
      if (this.mono() >= deadline - 200) notSent(T.noTime);
    };
    try {
      guard();
      await link.open();
      const revision = await link.ask(CMD.HWVER);
      if (this.identityOf(revision) !== 'ok') notSent(T.identityUnknown);
      // A GPIO held by a function of the system (UART, I2C, SPI: ALT mode) is never switched to output.
      const mode = await link.ask(CMD.MODEG, gpio);
      if (mode > MODE.OUTPUT) notSent(T.systemPin);
      let request;
      if (kind === 'switch') request = [CMD.WRITE, gpio, activeLevel];
      if (kind === 'pwm') {
        const range = await link.ask(CMD.PRG, gpio);
        if (!range) notSent(T.badValue);
        const duty = Math.round((value * range) / 100);
        request = [CMD.PWM, gpio, out.activeLow ? range - duty : duty];
      }
      if (kind === 'pulse') {
        if (this.storeState === 'unreadable' || this.storeState === 'unknown')
          notSent(T.dataUnreadable);
        const level = await link.ask(CMD.READ, gpio);
        if (level === activeLevel) notSent(T.alreadyActive);
        guard();
        pulseEntry = {
          host,
          gpio,
          level: 1 - activeLevel,
          at: this.now(),
          holdUntil: Infinity,
          attempt: 0,
          ownPulse: true,
        };
        // An off of this GPIO still owed goes first (its own timer): no pulse meanwhile.
        const owedNow = this.owed.get(key);
        if (owedNow) notSent(owedNow.check ? T.offFollowUp : T.offPending);
        this.owed.set(key, pulseEntry);
        const kept = await this.persistWithin(this.timings.storeTimeout);
        if (!kept) notSent(T.dataNotKept);
        request = [CMD.WRITE, gpio, activeLevel];
      }
      const inflight = deferred();
      let replied = false;
      try {
        await link.ask(request[0], request[1], request[2], {
          beforeSend: () => {
            guard();
            if (pulseEntry && this.owed.get(key) !== pulseEntry) notSent(T.cancelledByOff);
            // A newer "on" that leaves replaces the off still owed (not a pulse's own).
            const owed = this.owed.get(key);
            if (owed && owed !== pulseEntry) {
              this.timers.clearTimeout(owed.timer);
              this.owed.delete(key);
              this.persist();
            }
            job.sent = true;
            this.inflight.set(key, inflight.promise);
            if (pulseEntry) this.startPulse(key, pulseEntry);
          },
        });
        answered = true;
        replied = true;
      } catch (err) {
        if (err?.kind === 'device') replied = true;
        throw err;
      } finally {
        // Left without an answer: a reset (RST), never a FIN that lets queued bytes reach pigpiod later.
        if (job.sent && !replied) link.reset();
        inflight.resolve(replied);
        if (this.inflight.get(key) === inflight.promise) this.inflight.delete(key);
      }
      if (kind === 'pulse') return T.pulseDone(this.config.pulseMs);
      if (kind === 'switch') {
        const level = await link.ask(CMD.READ, gpio);
        return level === activeLevel ? T.onDone : T.notApplied;
      }
      const duty = await link.ask(CMD.GDC, gpio);
      return duty === request[2] ? T.pwmDone(value) : T.notApplied;
    } catch (err) {
      if (
        !job.sent &&
        pulseEntry &&
        pulseEntry.holdUntil === Infinity &&
        this.owed.get(key) === pulseEntry
      ) {
        // A pulse whose bytes never left: its off is not owed.
        this.owed.delete(key);
        this.persist();
      }
      if (err instanceof LinkError && err.kind === 'notSent') {
        if (err.reason instanceof CommandError) throw err.reason;
        throw new CommandError(T.unreachableCmd);
      }
      if (err instanceof CommandError) throw err;
      const sent = job.sent;
      if (!sent) {
        if (err?.kind === 'device') throw new CommandError(T.deviceError(err.code));
        throw new CommandError(T.unreachableCmd);
      }
      if (err?.kind === 'device' && !answered) {
        throw new CommandError(
          err.code === ERRORS.NOT_PERMITTED ? T.notPermitted : T.deviceError(err.code),
        );
      }
      // Written: the outcome is unknown (or the read back failed).
      return T.sentUnconfirmed;
    } finally {
      await link.close();
    }
  }

  /** The pulse length counts from its first byte; the module ends it itself. */
  startPulse(key, entry) {
    const timer = this.timers.setTimeout(() => {
      if (this.pulses.get(key) === timer) this.pulses.delete(key);
      if (this.owed.get(key) !== entry) return;
      entry.holdUntil = 0;
      this.sendOwed(entry);
    }, this.config.pulseMs);
    this.pulses.set(key, timer);
  }

  // --- status ----------------------------------------------------------------------

  refreshStatus() {
    if (this.statusQueued) return;
    this.statusQueued = true;
    queueMicrotask(() => {
      this.statusQueued = false;
      this.publishStatus();
    });
  }

  statusText() {
    const config = this.config;
    if (!config) return { connected: false, text: T.configLoading };
    if (config.problem) return { connected: false, text: T[config.problem] };
    const key = config.host.key;
    const parts = [];
    let connected = false;
    const state = this.info?.state;
    if (state === undefined) parts.push(T.configLoading);
    else if (state === 'unreachable') parts.push(T.unreachable(key));
    else if (state === 'protocol') parts.push(T.notPigpio(key));
    else if (state === 'pi5') parts.push(T.pi5);
    else if (state === 'other') {
      parts.push(
        T.otherDevice(
          revisionText(this.info.revision),
          createdRevision(this.createdDevice()) ?? '?',
        ),
      );
    } else {
      connected = true;
      parts.push(T.connected(key));
      if (this.notifyState === 'down') parts.push(T.notifyDown);
    }
    // Offs confirmed but still read again (an "on" never answered) are not counted.
    const owed = [...this.owed.values()].filter((e) => !e.check).length;
    if (owed) parts.push(T.owed(owed));
    for (const [gpio, text] of this.abandonedNotes) parts.push(T.offAbandoned(gpio, text));
    if (this.storeState === 'unreadable') parts.push(T.dataUnreadable);
    if (config.invalid) parts.push(T.ignored(config.invalid));
    if (state === undefined) return { connected: false, text: join(parts) };
    return { connected, text: join(parts) };
  }

  publishStatus() {
    if (this.stopped || !this.config) return;
    const { connected, text } = this.statusText();
    const message = pick(text, this.config.language);
    const signature = `${connected}|${message}`;
    if (signature === this.lastStatus) return;
    this.lastStatus = signature;
    this.gladys.setConnectionStatus(connected, text).catch(() => {
      if (this.lastStatus === signature) this.lastStatus = undefined;
    });
  }

  // --- stop --------------------------------------------------------------------------

  /** No "on" leaves any more; every pulse ends now; offs owed get 2 s (real time). */
  async stop() {
    if (this.stopped) return;
    this.stopping = true;
    this.timers.clearTimeout(this.pollTimer);
    this.timers.clearTimeout(this.flushTimer);
    this.timers.clearTimeout(this.dataTimer);
    this.closeNotifier();
    for (const [key, timer] of this.pulses) {
      this.timers.clearTimeout(timer);
      this.pulses.delete(key);
    }
    const sends = [];
    for (const entry of this.owed.values()) {
      entry.holdUntil = 0;
      sends.push(this.sendOwed(entry));
    }
    let timer;
    await Promise.race([
      Promise.allSettled(sends),
      new Promise((resolve) => (timer = setTimeout(resolve, this.timings.stopWindow))),
    ]);
    clearTimeout(timer);
    this.stopped = true;
    for (const entry of this.owed.values()) this.timers.clearTimeout(entry.timer);
    // What is still owed stays in /data for the next start.
    await this.persistWithin(this.timings.storeTimeout);
  }
}
