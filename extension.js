import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {BluezBatteries} from './bluez.js';
import {BatteryChip, BatteryWidget, TrayIndicator} from './widget.js';
import {levelOf} from './draw.js';

const HELPER_TIMEOUT_S = 12;     // kill the helper if a device hangs
const MENU_REFRESH_MIN_S = 30;   // opening a menu re-queries at most this often
const FIRST_POLL_DELAY_S = 3;

const nowS = () => Math.floor(GLib.get_real_time() / 1e6);

function ago(s) {
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    return `${Math.round(s / 3600)} h ago`;
}

function batteryIcon(pct) {
    if (pct === null || pct === undefined) return 'battery-missing-symbolic';
    if (pct < 5) return 'battery-level-0-symbolic';
    return `battery-level-${Math.min(100, Math.round(pct / 10) * 10)}-symbolic`;
}

const STATUS_TEXT = {
    no_reply: 'No reply from the device',
    no_data: 'Connected, but the device does not report its battery',
    no_access: 'No permission, install the udev rule (see README)',
    wired: 'Connected by cable, no battery data',
    error: 'Could not read battery',
};

// Optional separate top-bar button for one device (icon, bar, percentage + a details menu).
const DeviceButton = GObject.registerClass(
class DeviceButton extends PanelMenu.Button {
    _init(ext, id) {
        super._init(0.5, `Wireless battery: ${id}`);
        this._ext = ext;
        this._chip = new BatteryChip();
        this.add_child(this._chip);

        this._title = new PopupMenu.PopupMenuItem('', {reactive: false, can_focus: false,
            style_class: 'dongle-battery-title'});
        this._title.label.x_expand = true;
        this.menu.addMenuItem(this._title);
        this._source = new PopupMenu.PopupMenuItem('', {reactive: false, can_focus: false});
        this._source.label.style_class = 'dongle-battery-sub';
        this.menu.addMenuItem(this._source);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const row = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._bat = new St.Icon({style_class: 'popup-menu-icon'});
        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._pct = new St.Label({style_class: 'dongle-battery-pct'});
        this._sub = new St.Label({style_class: 'dongle-battery-sub'});
        text.add_child(this._pct);
        text.add_child(this._sub);
        row.add_child(this._bat);
        row.add_child(text);
        this.menu.addMenuItem(row);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const refresh = new PopupMenu.PopupMenuItem('Refresh now');
        refresh.connect('activate', () => this._ext.poll());
        this.menu.addMenuItem(refresh);
        const prefs = new PopupMenu.PopupMenuItem('Preferences');
        prefs.connect('activate', () => this._ext.openPreferences());
        this.menu.addMenuItem(prefs);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) this._ext.onMenuOpened();
        });
    }

    update(s, opts) {
        const good = s.status === 'ok';
        const shown = good ? s.battery : s.lastGood;
        const level = {low: 'dongle-battery-low', medium: 'dongle-battery-medium'}[levelOf(shown, opts.th)] ?? '';
        const t = nowS();

        this._chip.setDevice(s, this._ext.icon(s.kind), opts);
        this._title.label.text = s.name;
        this._source.label.text = s.source === 'bluetooth' ? 'Bluetooth' : '2.4 GHz receiver';
        this._bat.icon_name = batteryIcon(shown);
        this._pct.text = shown === null ? 'Unknown' : `${shown}%`;
        this._pct.style_class = `dongle-battery-pct ${level}`;
        this._sub.text = good
            ? (s.source === 'bluetooth' ? (s.charging ? 'Connected, charging' : 'Connected')
                : `Updated ${ago(t - s.lastGoodAt)}`)
            : (STATUS_TEXT[s.status] ?? STATUS_TEXT.error) +
              (s.lastGood !== null ? `, last known ${ago(t - s.lastGoodAt)}` : '');
    }
});

export default class WirelessBatteryExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._helper = GLib.build_filenamev([this.path, 'helper.py']);
        this._icons = new Map();
        this._dongle = new Map();    // helper.py: 2.4GHz devices + kernel HID batteries (keeps last good value)
        this._bt = new Map();        // Bluetooth devices from BlueZ
        this._devices = new Map();   // merged, de-duplicated view used by every surface
        this._buttons = new Map();   // id -> DeviceButton
        this._warned = new Set();    // ids already notified as low
        this._lastPoll = 0;
        this._busy = false;

        this._settingIds = [
            this._settings.connect('changed::poll-minutes', () => this._armTimer()),
            ...['show-tray', 'show-card'].map(k =>
                this._settings.connect(`changed::${k}`, () => this._setupSurfaces())),
            ...['show-buttons', 'show-percentage', 'show-bar', 'bar-style', 'low-threshold', 'medium-threshold'].map(k =>
                this._settings.connect(`changed::${k}`, () => this._sync())),
        ];

        this._bluez = new BluezBatteries(() => this._onBluez());
        this._bluez.start();
        this._setupSurfaces();

        this._firstTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, FIRST_POLL_DELAY_S, () => {
            this._firstTimer = 0;
            this.poll();
            return GLib.SOURCE_REMOVE;
        });
        this._armTimer();
    }

    disable() {
        for (const k of ['_timer', '_firstTimer', '_kill'])
            if (this[k]) { GLib.source_remove(this[k]); this[k] = 0; }
        this._cancel?.cancel();
        this._proc?.force_exit();
        this._cancel = this._proc = null;
        this._bluez?.stop();
        this._bluez = null;
        this._teardownSurfaces();
        for (const id of this._settingIds ?? []) this._settings.disconnect(id);
        for (const b of this._buttons?.values() ?? []) b.destroy();
        this._buttons = this._dongle = this._bt = this._devices = this._warned = this._icons = null;
        this._settings = null;
    }

    icon(kind) {
        const custom = {keyboard: 'dongle-keyboard-symbolic', mouse: 'dongle-mouse-symbolic'}[kind];
        const key = custom ?? kind;
        if (!this._icons.has(key)) {
            const themed = {headphones: 'audio-headphones-symbolic', gamepad: 'input-gaming-symbolic',
                phone: 'phone-symbolic', bluetooth: 'bluetooth-active-symbolic'}[kind];
            this._icons.set(key, custom
                ? Gio.icon_new_for_string(GLib.build_filenamev([this.path, 'icons', `${custom}.svg`]))
                : themed ? new Gio.ThemedIcon({name: themed})
                    : Gio.icon_new_for_string(GLib.build_filenamev([this.path, 'icons', 'dongle-receiver-symbolic.svg'])));
        }
        return this._icons.get(key);
    }

    // ---- surfaces: system tray indicators + Quick Settings card ---------------------------

    _setupSurfaces() {
        this._teardownSurfaces();
        const qs = Main.panel.statusArea.quickSettings;
        if (qs?.menu) {
            if (this._settings.get_boolean('show-tray')) {
                this._tray = new TrayIndicator();
                qs.addExternalIndicator(this._tray);
            }
            if (this._settings.get_boolean('show-card')) {
                this._widget = new BatteryWidget();
                // Right below the header row (above the sliders); falls back to the end.
                const sibling = qs.menu.getFirstItem()?.get_next_sibling();
                if (sibling) qs.menu.insertItemBefore(this._widget, sibling, 2);
                else qs.menu.addItem(this._widget, 2);
            }
            this._qsMenu = qs.menu;
            this._qsOpenId = qs.menu.connect('open-state-changed', (_m, open) => {
                if (open) this.onMenuOpened();
            });
        }
        this._sync();
    }

    _teardownSurfaces() {
        if (this._qsMenu && this._qsOpenId) this._qsMenu.disconnect(this._qsOpenId);
        this._qsMenu = null;
        this._qsOpenId = 0;
        this._tray?.destroy();
        this._tray = null;
        this._widget?.destroy();
        this._widget = null;
    }

    onMenuOpened() {
        this._sync();
        if (nowS() - this._lastPoll > MENU_REFRESH_MIN_S) this.poll();
    }

    _armTimer() {
        if (this._timer) GLib.source_remove(this._timer);
        const minutes = this._settings.get_int('poll-minutes');
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, minutes * 60, () => {
            this.poll();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // ---- 2.4GHz + kernel HID: query helper.py (hidraw I/O stays out of the shell process) ----

    poll() {
        if (this._busy) return;
        this._busy = true;
        this._cancel = new Gio.Cancellable();
        let proc;
        try {
            proc = Gio.Subprocess.new(['python3', '-I', this._helper],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            this._busy = false;
            console.error(`dongle-battery: cannot start helper: ${e.message}`);
            return;
        }
        this._proc = proc;
        this._kill = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, HELPER_TIMEOUT_S, () => {
            this._kill = 0;
            proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        proc.communicate_utf8_async(null, this._cancel, (p, res) => {
            if (this._kill) { GLib.source_remove(this._kill); this._kill = 0; }
            this._busy = false;
            this._proc = null;
            try {
                const [, out] = p.communicate_utf8_finish(res);
                this._applyHelper(JSON.parse(out));
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.error(`dongle-battery: helper failed: ${e.message}`);
            }
        });
    }

    _applyHelper(data) {
        const t = nowS();
        this._lastPoll = t;
        const next = new Map();
        for (const d of data.devices) {
            const prev = this._dongle.get(d.id) ?? {};
            const s = {...d, source: d.source ?? '2.4ghz', lastGood: prev.lastGood ?? null, lastGoodAt: prev.lastGoodAt ?? 0};
            if (d.status === 'ok') { s.lastGood = d.battery; s.lastGoodAt = t; }
            next.set(d.id, s);
        }
        this._dongle = next;
        this._sync();
    }

    // ---- Bluetooth: BlueZ events -------------------------------------------------------------

    _onBluez() {
        if (!this._bluez) return;
        const t = nowS();
        const next = new Map();
        for (const d of this._bluez.devices()) {
            const prev = this._bt.get(d.id);
            const changed = !prev || prev.battery !== d.battery;
            next.set(d.id, {...d, lastGood: d.battery, lastGoodAt: changed ? t : prev.lastGoodAt});
        }
        // Discovery and RSSI updates fire many BlueZ signals; only re-render on a real change.
        const key = m => [...m.values()].map(d => `${d.id}:${d.battery}:${d.name}`).join('|');
        if (key(next) === key(this._bt)) return;
        this._bt = next;
        this._sync();
    }

    // ---- merge, de-duplicate, render -----------------------------------------------------------

    _merge() {
        const bt = [...this._bt.values()];
        const addrs = new Set(bt.map(d => d.addr).filter(Boolean));
        const all = [...this._dongle.values(), ...bt];
        const btLike = all.filter(d => d.source === 'bluetooth');
        const out = new Map();
        for (const d of all) {
            // Kernel HID entry for a device BlueZ already reports: keep the BlueZ one.
            if (d.source === 'bluetooth' && this._dongle.has(d.id) && addrs.has(d.addr)) continue;
            // A device now connected over Bluetooth is not on its 2.4GHz receiver: hide the receiver entry.
            if (d.source === '2.4ghz' && d.match?.length &&
                btLike.some(b => b.kind === d.kind &&
                    d.match.some(m => b.name.toLowerCase().includes(m)))) continue;
            out.set(d.id, d);
        }
        return out;
    }

    _sync() {
        if (!this._devices) return;
        this._devices = this._merge();
        const showButtons = this._settings.get_boolean('show-buttons');
        const th = this._thresholds();
        const opts = {
            th,
            showPct: this._settings.get_boolean('show-percentage'),
            barStyle: this._settings.get_boolean('show-bar') ? this._settings.get_string('bar-style') : null,
        };

        for (const [id, rec] of this._devices) {
            this._checkLow(id, rec);
            if (showButtons && !this._buttons.has(id)) {
                const b = new DeviceButton(this, id);
                this._buttons.set(id, b);
                Main.panel.addToStatusArea(`${this.uuid}-${id}`, b);
            }
        }
        for (const [id, b] of [...this._buttons]) {
            if (showButtons && this._devices.has(id)) continue;
            b.destroy();
            this._buttons.delete(id);
        }
        for (const id of [...this._warned]) if (!this._devices.has(id)) this._warned.delete(id);

        const list = [...this._devices.values()];
        for (const [id, b] of this._buttons) b.update(this._devices.get(id), opts);
        this._tray?.setDevices(list, r => this.icon(r.kind), opts);
        this._widget?.setDevices(list, r => this.icon(r.kind), th);
    }

    // low = red (also the notification threshold), medium = yellow; medium never below low.
    _thresholds() {
        const low = this._settings.get_int('low-threshold');
        return {low, medium: Math.max(this._settings.get_int('medium-threshold'), low)};
    }

    _checkLow(id, s) {
        if (s.status !== 'ok' || !this._settings.get_boolean('notify')) return;
        const th = this._thresholds().low;
        if (s.battery <= th && !this._warned.has(id)) {
            this._warned.add(id);
            Main.notify('Battery low', `${s.name}: ${s.battery}%`);
        } else if (s.battery > th + 5) {
            this._warned.delete(id);
        }
    }
}
