# Third-party notices

This integration bundles no third-party code and ports none. It talks to pigpiod through the protocol described
in the official pigpio documentation, "pigpio socket interface"
(<https://abyz.me.uk/rpi/pigpio/sif.html>), with the command numbers, error codes and the notification report
format of the C interface page (<https://abyz.me.uk/rpi/pigpio/cif.html>) and the daemon options of
<https://abyz.me.uk/rpi/pigpio/pigpiod.html>, read on 2026-12-02. pigpio (joan2937/pigpio, release V79) is
released under the Unlicense (public domain); no text of its documentation is copied.

Its only runtime dependency is `@gladysassistant/integration-sdk` (Apache-2.0), installed from npm.

Raspberry Pi is a trademark of Raspberry Pi Ltd, named only to say which devices the integration talks to. This
project is not affiliated with the pigpio project nor with Raspberry Pi Ltd.
