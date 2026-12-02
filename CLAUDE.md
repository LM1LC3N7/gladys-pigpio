# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration** for the GPIO of a Raspberry Pi
through pigpiod and its documented socket interface (TCP 8888): a Node.js
service (Node 22+, ESM, no build step) in its own sandboxed Docker container,
talking to Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency.

## Commands

```bash
npm install
npm test                                  # node --test --test-timeout=60000
node --test test/offs.test.js             # one file
npm run lint
npm run format:check
node scripts/mutants.mjs                  # mutation check of the guards (one at a time, use memcap)
```

## Architecture

```
index.js                          SDK wiring only: boot (/data offs), handlers, connect()
src/handlers.js                   the SDK handlers, shared with the tests; getConfig() retried without end
src/app.js                        PigpioApp: configuration, readings, commands, offs owed, publication, status
src/link.js                       one short TCP connection: one 16-byte request at a time, echo checked
src/notifier.js                   the notification socket (NOIB): 12-byte level reports
src/protocol.js                   the socket interface (pure): commands, errors, reports, revisions
src/devices.js                    the Gladys device (pure)
src/store.js                      /data: the offs still owed
src/events.js                     rate limit of what is published
src/config.js, src/constants.js   normalization, every bound and timing
src/i18n.js                       French and English texts
test/                             node --test, the SDK fake Gladys + test/helpers/fakePigpio.js (TCP)
```

Safety rules (see TODO.md "Decisions"): a GPIO not listed is never written;
inputs are only read; "on" (switch, PWM, pulse) is off by default, the option
read again right before the bytes leave, the identity (HWVER) read again on
the same connection; a pulse output is a push button, never a switch, its
off written in `/data` before the first byte. "Off" needs neither the option,
nor the identity, nor the configuration (device params), goes on its own
connection, is written again after an "on" that was in flight, read back,
tried within 250 ms, then owed (memory and `/data`) and sent again on its own
timer, at every reading and at every start, without end.

## Rules

- **External ids are forever.** pigpiod gives no serial number: the id is the
  configured address (dots and colons turned into dashes), checked against the
  hardware revision. Feature keys `<role>-<bcm>` are forever too.
- **The container rootfs is read-only.** Write only under `/data`.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand (0.1.0 was the one exception). `test/manifest.test.js` checks they
  agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md`. Never write a version heading.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`.
  The catalog `description` holds 10 to 100 characters per language.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests touch loopback only, and every wait in them is bounded.
