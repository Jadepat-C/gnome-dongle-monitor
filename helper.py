#!/usr/bin/env python3
"""Read battery levels from 2.4GHz receivers and print them as JSON.

Runs as a short-lived subprocess so a stuck HID read can never block the
GNOME Shell process. Only the vendor-defined HID interfaces are opened (never
the keyboard/mouse interfaces), and only a read-only status query is sent.

  Keychron Ultra-Link 8K (3434:d028)  vendor iface (usage page 0xFFC1):
      write  B3 06 00...   -> reply B4 06 ... [20] = battery %
      (protocol as implemented by the keychron-battery kernel module)
  ASUS ROG Omni Receiver (0b05:1ace)  vendor iface (usage page 0xFF02):
      write  02 12 01 00... -> reply 02 12 01 ... [6] = battery %
      (protocol as used by the PeripheralBattery macOS app)
"""
import glob
import json
import os
import select
import signal
import sys
import time


def hid_nodes(vid, pid):
    """Yield (devnode, report_descriptor_bytes) for every hidraw node of vid:pid."""
    want = f"HID_ID=0003:0000{vid:04X}:0000{pid:04X}"
    for h in sorted(glob.glob("/sys/class/hidraw/hidraw*")):
        try:
            dev = os.path.realpath(h + "/device")
            if want in open(dev + "/uevent").read():
                yield "/dev/" + os.path.basename(h), open(dev + "/report_descriptor", "rb").read()
        except OSError:
            continue


def usb_present(vid, pid):
    return any(True for _ in hid_nodes(vid, pid))


def find_vendor_node(vid, pid, desc_prefix):
    for node, rd in hid_nodes(vid, pid):
        if rd.startswith(bytes(desc_prefix)):
            return node
    return None


def drain(fd):
    while select.select([fd], [], [], 0.05)[0]:
        try:
            os.read(fd, 128)
        except BlockingIOError:
            break


def exchange(fd, request, accept, attempts=3, wait=0.8, pre=None):
    """Send `request`, return the first reply for which accept(reply) is not None."""
    for n in range(attempts):
        drain(fd)
        if pre and n > 0:
            os.write(fd, pre)
            time.sleep(0.2)
        os.write(fd, request)
        end = time.monotonic() + wait
        while time.monotonic() < end:
            if select.select([fd], [], [], 0.1)[0]:
                try:
                    reply = os.read(fd, 128)
                except BlockingIOError:
                    continue
                value = accept(reply)
                if value is not None:
                    return value
        time.sleep(0.1)
    return None


def query(node, request, accept, pre=None):
    try:
        fd = os.open(node, os.O_RDWR | os.O_NONBLOCK)
    except PermissionError:
        return "no_access", None
    except OSError:
        return "error", None
    try:
        value = exchange(fd, request, accept, pre=pre)
    except OSError:
        return "error", None
    finally:
        os.close(fd)
    return ("ok", value) if value is not None else ("no_reply", None)


def keychron():
    if not usb_present(0x3434, 0xD028):
        return None
    node = find_vendor_node(0x3434, 0xD028, [0x06, 0xC1, 0xFF])
    entry = {"id": "keychron-mouse", "name": "Keychron mouse (Ultra-Link 8K)", "kind": "mouse",
             "match": ["keychron"], "battery": None, "status": "error"}
    if node:
        def accept(r):
            return r[20] if len(r) > 20 and r[0] == 0xB4 and r[1] == 0x06 and r[20] <= 100 else None
        entry["status"], entry["battery"] = query(node, bytes([0xB3, 0x06]) + bytes(62), accept)
    return entry


def asus():
    entry = {"id": "asus-falchion", "name": "ROG Falchion RX (Omni Receiver)", "kind": "keyboard",
             "match": ["falchion", "rog"], "battery": None, "status": "error"}
    if usb_present(0x0B05, 0x1ACE):
        node = find_vendor_node(0x0B05, 0x1ACE, [0x06, 0x02, 0xFF])
        if node:
            def accept(r):
                return r[6] if len(r) > 6 and r[0] == 2 and r[1] == 0x12 and r[2] == 0x01 and r[6] <= 100 else None
            entry["status"], entry["battery"] = query(
                node, bytes([2, 0x12, 0x01]) + bytes(61), accept, pre=bytes([2, 0x12, 0x00]) + bytes(61))
        return entry
    if usb_present(0x0B05, 0x1B04):          # keyboard connected by cable
        entry.update(name="ROG Falchion RX (wired)", status="wired")
        return entry
    return None


class _Timeout(Exception):
    pass


def _alarm(_sig, _frm):
    raise _Timeout()


def read_sysfs(path, timeout=3):
    """Read a sysfs attribute; returns (text, None) or (None, reason). Reading a HID battery can
    make the kernel ask the device, which may stall, so bound it with an alarm."""
    old = signal.signal(signal.SIGALRM, _alarm)
    signal.alarm(timeout)
    try:
        with open(path) as f:
            return f.read().strip(), None
    except _Timeout:
        return None, "timeout"
    except OSError as e:
        return None, e.strerror or "error"
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)


def uevent(path):
    out = {}
    try:
        for line in open(path + "/uevent"):
            k, _, v = line.strip().partition("=")
            out[k] = v
    except OSError:
        pass
    return out


def input_kind(dev):
    """Classify a HID device from its input capabilities: gamepad, mouse, keyboard or bluetooth."""
    bits = 64 if sys.maxsize > 2**32 else 32

    def has(words, n):
        i = n // bits
        return i < len(words) and (words[-1 - i] >> (n % bits)) & 1

    for inp in glob.glob(dev + "/input/input*"):
        if glob.glob(inp + "/js*"):
            return "gamepad"

        def caps(name):
            try:
                return [int(w, 16) for w in open(f"{inp}/capabilities/{name}").read().split()]
            except (OSError, ValueError):
                return []
        if has(caps("rel"), 0) and has(caps("rel"), 1):          # REL_X + REL_Y
            return "mouse"
        if has(caps("key"), 30):                                  # KEY_A
            return "keyboard"
    return "bluetooth"


def kernel_hid_batteries():
    """Bluetooth HID devices whose battery the kernel exposes as power_supply `hid-*-battery-*`
    (Xbox, PlayStation, Nintendo pads and others). No permissions needed. The kernel only has a
    value once the device has sent a battery report; until then the device is listed as no_data."""
    out = []
    for ps in sorted(glob.glob("/sys/class/power_supply/hid-*")):
        dev = os.path.realpath(ps + "/device")
        ev = uevent(dev)
        if not ev.get("HID_ID", "").startswith("0005:"):       # Bluetooth only
            continue
        text, _why = read_sysfs(ps + "/capacity")
        status = "no_data"
        battery = None
        if text is not None and text.isdigit() and int(text) <= 100:
            status, battery = "ok", int(text)
        charging = (read_sysfs(ps + "/status")[0] or "") == "Charging" if status == "ok" else False
        kind = input_kind(dev)
        uniq = ev.get("HID_UNIQ", "").lower()
        out.append({"id": f"hid:{uniq or os.path.basename(ps)}", "name": ev.get("HID_NAME") or "Bluetooth device",
                    "kind": kind, "source": "bluetooth", "addr": uniq, "battery": battery,
                    "status": status, "charging": charging})
    return out


def main():
    devices = [d for d in (keychron(), asus()) if d] + kernel_hid_batteries()
    json.dump({"time": int(time.time()), "devices": devices}, sys.stdout)
    print()


if __name__ == "__main__":
    main()
