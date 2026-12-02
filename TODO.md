# TODO

## Decisions

- 2026-12-02 — Version 0.1.0 set by hand (package.json, lock, manifest, docker_image); the Release
  workflow owns it from now on. SDK `^0.16.1` (latest published on 2026-12-02). `gladys_version`
  `>=5.1.0`, no `countries` (worldwide), no `keywords`. Categories `protocols` (a bridge to whatever is
  wired to the GPIO, devices the integration does not own) and `lighting` (relays, switches).
- Reference: the official pigpio documentation, socket interface (sif.html), C interface (cif.html:
  report format, flags bits 5/6/7, error codes, modes) and pigpiod.html (options -n, -x, -l), read on
  2026-12-02. pigpio is under the Unlicense (joan2937/pigpio, last release V79, last push 2024-06). No
  code read or ported. The old Gladys 3 GPIO modules (abandoned) were not read.
- Transport: one short connection per job (reading, command, off), one request in flight, never pipelined;
  pigpiod serves several clients, so an off never waits behind a reading or a command. Answers are exactly
  16 bytes and must echo cmd, p1, p2; anything else cuts the connection. Little endian.
- Identity: no serial; the external id is the configured address; the hardware revision (HWVER) of the
  created device (param `hw_revision`) is compared at every reading and on the connection of every "on".
  Another revision: states not published, "on" refused, offs still sent. Pi 5 (BCM2712) refused (pigpio does
  not support it).
- GPIO: BCM 2 to 27 only, each in one list (a GPIO in two lists stops the configuration). Inputs: only read
  (BR1 at the interval, NOIB/NB notifications), never a mode nor a pull written (set them in config.txt).
  Outputs: switch (switch/binary), PWM (switch/dimmer 0-100, duty from PRG, read back with GDC), pulse
  (button/push "pulse" + "off" + level read only; never a switch: a gate). Active-low outputs listed by the
  user; the off level of each is kept in the device param `active_low` too.
- "On": off by default (`allow_outputs`), read again in `beforeSend`, with the GPIO role, the per-GPIO off
  number (an off cancels every "on" still waiting) and the deadline (3.3 s). Commands are serialized per GPIO,
  never per Pi (a scene on 5 GPIO sets all 5). An "on" waits for an off of its GPIO being sent, so an older off
  never lands after it; once its bytes leave it replaces the off still owed. Read back: equal = done, else
  "not applied yet"; no answer = "sent, without confirmation"; never left = "nothing sent".
- Pulse: refused when the output is already active (READ), when an off of that GPIO is owed, or when `/data`
  is unreadable or the off cannot be written in it (awaited, 2 s at most); the pulse timer starts at the first
  byte; the module ends the pulse itself (pigpio TRIG is limited to 100 µs).
- Off (protective): never refused by the option, the identity, the configuration (device params `address`,
  `active_low` and `outputs` used before it is read, or while it has no usable address: review r1, B1) or a
  reading; refused only for a GPIO not listed with that role, an
  unknown device or an invalid value. WRITE inactive level (it also stops PWM), WRITE again after an "on" that
  was in flight (1.5 s at most), READ back; tried 3 times within 250 ms, then owed in memory always and in
  `/data` when readable, sent again on its own timer (1, 2, 5, 10, 30 s, then every minute, without end), at
  every reading that reached the Pi and at every start (`app.boot()`, before the configuration). Stop: no "on"
  leaves, pulses end at once, offs owed get 2 s (real time), the rest stays in `/data`.
- Review r1 (2026-12-02): an owed off follows the configuration at every start and before every resend (a GPIO
  now an input: dropped, never written; an output: off level of its current `active_low`; in no list: kept; a
  pulse of this process keeps its level; at boot, before the configuration, sent as kept). An "on" left without
  answer is closed by a reset (RST) and the off it raced is read again 5, 20, 60 s later (written again if
  contradicted; not counted as unconfirmed). MODEG read before every "on": ALT mode (UART, I2C, SPI) refused.
  Offs owed to an old address stay sent every minute until confirmed (documented). Guards: scripts/mutants.json
  (49 mutants, all killed).
- Review r2 (2026-12-02): MODEG is read before the first WRITE of an off. ALT mode (UART, I2C, SPI): off
  dropped without writing (log, status, /data updated). Input mode: dropped without writing only when the GPIO is
  not in the outputs of the configuration in force (a configured output back to input after a Pi restart gets
  its off level: the safe state). MODEG failing: written anyway (an off is never blocked by a failed reading).
  A pulse during the follow-up readings gets its own refusal text (the status does not count them). Mutants:
  49, all killed.
- Publication: only for the created device, only on change, at most every 250 ms per feature (the last level
  always goes), 300 per minute in all; `connected`, a saved configuration and a device created forget the
  published values (fresh readings only). Readings every `poll_interval` (5-3600 s, default 30) from the start
  of the previous one; a saved configuration or a reconnection reads nothing sooner (a new address does); the
  test button reads only if the last reading is 5 s old. A notification socket silent 150 s (pigpiod sends an
  "alive" report every minute) is closed and opened again by the next reading.
- `/data`: only the offs owed (address, GPIO, level, date); read bounded (2 s, 64 KB, regular file, no link);
  unreadable is never overwritten (pulses refused), read again every 10 s.

## Later

- Confirm on a real Raspberry Pi (pigpiod V79): the echo of p1/p2 in every answer, NOIB then NB on another
  socket, the alive report period.
- Several Raspberry Pi in one installation.
- pigpiod glitch filter (FG) or a debounce option for noisy inputs.
- Mutation check of the guards: `memcap node scripts/mutants.mjs` (scripts/mutants.json).

## Next patch

- Review r3 minors (`_lots/lot26/reviews/pigpio-r3.md`): replace the pattern of mutant #5 (no longer matches the code; the reviewer used two replacement mutants); an off abandoned at boot is not shown in the status (`start()` clears the note, `src/app.js:425`) while the docs say it is.
