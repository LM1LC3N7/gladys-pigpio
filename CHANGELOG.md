# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.1] - 2026-12-02

### Added

- GPIO of a Raspberry Pi through the pigpiod socket interface (TCP 8888): inputs
  notified at once (scene triggers), on/off outputs, PWM outputs (0-100 %),
  pulse outputs for gates (push buttons, never a switch).
- Outputs off by default (option "Allow the outputs"), only the GPIO listed;
  active-low outputs.
- Turning off never refused by the option, read back, sent again until
  confirmed, kept in `/data` across restarts.
- French and English documentation.

[Unreleased]: https://github.com/LM1LC3N7/gladys-pigpio/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-pigpio/releases/tag/v0.1.1
