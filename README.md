# 2.4GHz Dongle Monitor (GNOME Shell 50)

Top-bar indicator for 2.4GHz wireless mouse/keyboard receivers.

- Detects USB receivers via udev (HID keyboard/mouse interfaces only, so Wi-Fi/Bluetooth radios are ignored).
- Known by name (`receiver`, `dongle`, `2.4G`, `Unifying`, `Lightspeed`, `Ultra-Link`, `Bolt`...) or by ID list in `extension.js`.
- Anything else that cannot be told apart from a wired device (e.g. ROG Falchion RX `0b05:1b04`) appears under
  "Other USB input devices" in the menu: toggle it on to treat it as a receiver (stored in `extra-ids`).
- Notifies on plug / unplug.
- "Last input" is the time the shell last saw a key/mouse/scroll event from that device (timestamps only, no key contents).
  It is not battery level: 2.4GHz dongles do not expose that to the OS without vendor protocols.

Install: it lives in `~/.local/share/gnome-shell/extensions/dongle-monitor@local/`.
After first install log out/in (Wayland), then `gnome-extensions enable dongle-monitor@local`.
Debug: `journalctl -f -o cat /usr/bin/gnome-shell`.
Settings schema changes need `glib-compile-schemas schemas/`.

## License

MIT, see [LICENSE](LICENSE).
