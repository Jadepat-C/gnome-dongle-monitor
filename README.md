<img src="logo.svg" alt="logo" width="96" align="right">

# Wireless Battery Monitor (GNOME Shell 50)

Battery levels of your 2.4GHz and Bluetooth peripherals, shown wherever you like (any combination,
in Preferences):

- **System tray indicators:** icons in the top-right cluster next to Wi-Fi and volume (like Bluetooth
  Battery Meter). Clicking opens the quick settings menu.
- **Quick Settings card:** an iOS/macOS-widget-style card under the header row of the quick settings
  menu, with a progress ring per device (icon inside, percentage and name below).
- **Separate top bar buttons** (off by default): one button per device with its own menu.

Indicators can show the **percentage**, a **battery bar**, both, or just the icon. The bar comes in three
styles: **horizontal**, **vertical**, or a **circle around the icon**. Colors follow two thresholds you can
set in Preferences: green above the *medium* level (default 50%), yellow at or below it, red at or below the
*low* level (default 20%). The low level also triggers the low-battery notification.

If a device is connected over Bluetooth, its 2.4GHz receiver entry is hidden (same kind of device and
vendor name, e.g. a Keychron mouse), so one device never appears twice.

### Bluetooth

Read from BlueZ (`org.bluez.Battery1` on connected devices), event driven, no polling and no permissions
needed. Only connected devices that report a battery are listed. If a device you expect is missing, it
may not expose a battery to BlueZ; some devices need BlueZ's experimental mode
(`Experimental = true` under `[General]` in `/etc/bluetooth/main.conf`, then restart `bluetooth`).

Bluetooth gamepads and other classic-Bluetooth HID devices are read from the kernel's own battery node
(`/sys/class/power_supply/hid-*-battery-*`, no permissions needed). The kernel only has a value once the
device has sent a battery report; a device that never does (for example a GuliKit controller in Xbox
mode) is listed as "does not report its battery" instead of showing a made-up number. Some controllers
do report in another Bluetooth mode (Switch / PlayStation style); re-pair in that mode to try.

### 2.4GHz receivers

| Device | Receiver | Interface used | Query |
|---|---|---|---|
| Keychron mouse (M5/M6 8K) | Keychron Ultra-Link 8K `3434:d028` | vendor HID, usage page `0xFFC1` | write `B3 06`, reply `B4 06`, battery = byte 20 |
| ASUS ROG Falchion RX keyboard | ROG Omni Receiver `0b05:1ace` | vendor HID, usage page `0xFF02` | write `02 12 01`, reply `02 12 01`, battery = byte 6 |

Protocols come from the open-source
[keychron-battery](https://github.com/xdarklight/keychron-battery) kernel module and the
[PeripheralBattery](https://github.com/Yng314/PeripheralBattery) macOS app. Only these two read-only
status queries are sent; the keyboard/mouse HID interfaces are never opened.

Linux exposes no battery for these receivers (UPower is empty), so this reads them over hidraw.

## Files

`extension.js` (top-bar buttons, merges both sources), `widget.js` (tray indicator, bar styles, Quick Settings card), `draw.js` (bar/ring drawing and level colors), `bluez.js`
(Bluetooth batteries), `helper.py` (2.4GHz queries), `icons/` (symbolic keyboard, mouse
and receiver icons), `logo.svg`, `udev/` (permission rule), `prefs.js` + `schemas/` (settings).

## How it works

`helper.py` does all hidraw I/O in a short-lived subprocess (so a stuck device can never freeze the
shell), prints JSON, and is killed after 12 s. The extension runs it every 5 minutes (configurable)
and when the menu is opened (at most every 30 s). Each query briefly wakes the receiver, so don't poll
too often. If a device is asleep the last known value is shown with its age.

## Install

Copy to `~/.local/share/gnome-shell/extensions/dongle-monitor@local/`, run
`glib-compile-schemas schemas/`, log out and in (Wayland), then
`gnome-extensions enable dongle-monitor@local`. Logs: `journalctl -f -o cat /usr/bin/gnome-shell`.

### Permissions (udev)

The hidraw nodes are root-only by default. The Keychron one needs a rule too (Keychron's own
[udev rules](https://launcher.keychron.com) for the Launcher work, e.g. `70-keychron.rules`).
For the ASUS receiver, `udev/70-dongle-monitor.rules` opens only the vendor interface (interface 2):

    sudo install -m 644 udev/70-dongle-monitor.rules /etc/udev/rules.d/
    sudo udevadm control --reload && sudo udevadm trigger -s hidraw

Check the helper by hand: `python3 -I helper.py`.

Not supported: devices on other receivers, charging state, ASUS keyboards connected by cable
(shown as "connected by cable").

## License

MIT, see [LICENSE](LICENSE).
