# gladys-pigpio

External integration for [Gladys Assistant](https://gladysassistant.com) (5.1.0 or later): the GPIO of a
Raspberry Pi on the local network, through the documented socket interface of **pigpiod** (TCP port 8888),
without any account. **Unofficial, not affiliated with the pigpio project nor Raspberry Pi Ltd. Never tested
with a real device.**

- inputs: binary sensors, changes notified by pigpiod at once (scene triggers), read only;
- on/off outputs (switches), PWM outputs (dimmers 0-100 %), pulse outputs for gates (a "pulse" push button,
  never a switch, and an "off" button): **off by default** (option "Allow the outputs"), only the GPIO the user
  lists;
- turning off needs neither the option nor a reading, is read back and sent again until confirmed, even after a
  restart (`/data`).

pigpiod has no password: keep it on the local network and limit it to Gladys (`pigpiod -n`). The Raspberry Pi 5
is not supported by pigpio.

User guide: [français](docs/fr.md) · [English](docs/en.md).

## Development

```bash
npm install
npm test               # node --test (fake Gladys of the SDK, fake pigpiod on loopback TCP)
npm run lint
npm run format:check
npm run cover          # regenerates cover.png
node scripts/mutants.mjs   # mutation check of the guards (use memcap)
```

Architecture, rules and decisions: [CLAUDE.md](CLAUDE.md) and [TODO.md](TODO.md). Written from the official
pigpio documentation (socket interface), no third-party code, see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

Apache-2.0, see [LICENSE](LICENSE). Raspberry Pi is a trademark of Raspberry Pi Ltd, named only to say which
devices the integration talks to.
