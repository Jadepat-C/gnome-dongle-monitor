import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GUdev from 'gi://GUdev';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const ACTIVE_MS = 3000;        // "active now" window after the last input event
const RESCAN_DELAY_MS = 300;   // debounce for udev hotplug bursts
const REFRESH_SECONDS = 1;     // label refresh while the menu is open

// Product names that identify a 2.4GHz receiver.
const NAME_RE = /receiver|dongle|2\.4\s*g|unifying|lightspeed|ultra-?link|bolt|nano|usb\s*rf/i;
// Known receivers whose name does not say so ("vendor:product", lowercase hex).
const KNOWN_IDS = new Set([
    '3434:d028',  // Keychron Ultra-Link 8K
    '046d:c52b', '046d:c532', '046d:c534', '046d:c539', '046d:c53a',
    '046d:c53f', '046d:c547', '046d:c548',  // Logitech Unifying / Lightspeed / Bolt
]);

const ACTIVITY_EVENTS = new Set([
    Clutter.EventType.MOTION,
    Clutter.EventType.BUTTON_PRESS,
    Clutter.EventType.BUTTON_RELEASE,
    Clutter.EventType.KEY_PRESS,
    Clutter.EventType.KEY_RELEASE,
    Clutter.EventType.SCROLL,
]);

const normId = (vid, pid) => `${vid}`.toLowerCase().padStart(4, '0') + ':' + `${pid}`.toLowerCase().padStart(4, '0');
const nowMs = () => GLib.get_monotonic_time() / 1000;

function ago(ms) {
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s} s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    return `${Math.round(s / 3600)} h ago`;
}

// Collect every USB keyboard/mouse input node, grouped by USB vendor:product.
function scanUsbInput(client) {
    const groups = new Map();
    for (const dev of client.query_by_subsystem('input')) {
        if (!dev.get_device_file()) continue;                     // event nodes only
        if (dev.get_property('ID_INPUT') !== '1' || dev.get_property('ID_BUS') !== 'usb') continue;
        const kb = dev.get_property('ID_INPUT_KEYBOARD') === '1';
        const mouse = dev.get_property('ID_INPUT_MOUSE') === '1' ||
            dev.get_property('ID_INPUT_TOUCHPAD') === '1';
        if (!kb && !mouse) continue;

        const vid = dev.get_property('ID_VENDOR_ID');
        const pid = dev.get_property('ID_MODEL_ID');
        if (!vid || !pid) continue;
        const id = normId(vid, pid);

        let g = groups.get(id);
        if (!g) {
            const vendor = (dev.get_property('ID_VENDOR') ?? '').replace(/_/g, ' ');
            const model = (dev.get_property('ID_MODEL') ?? id).replace(/_/g, ' ');
            const name = model.toLowerCase().startsWith(vendor.toLowerCase()) ? model : `${vendor} ${model}`.trim();
            g = {id, name, keyboard: false, mouse: false};
            groups.set(id, g);
        }
        g.keyboard ||= kb;
        g.mouse ||= mouse;
    }
    return groups;
}

const Indicator = GObject.registerClass(
class DongleIndicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.5, '2.4GHz Dongle Monitor');
        this._ext = ext;
        this._settings = ext.getSettings();
        this._client = new GUdev.Client({subsystems: ['input']});
        this._lastSeen = new Map();     // "vid:pid" -> monotonic ms of last input event
        this._deviceIds = new Map();    // Clutter.InputDevice -> "vid:pid"
        this._receivers = new Map();    // "vid:pid" -> group
        this._rows = new Map();         // "vid:pid" -> {status}
        this._firstScan = true;

        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._icon = new St.Icon({icon_name: 'input-mouse-symbolic', style_class: 'system-status-icon'});
        this._count = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._icon);
        box.add_child(this._count);
        this.add_child(box);

        this._buildStaticMenu();

        this._uevent = this._client.connect('uevent', (_c, _action, dev) => {
            if (dev.get_subsystem() === 'input') this._scheduleRescan();
        });
        this._stageId = global.stage.connect('captured-event', this._onEvent.bind(this));
        this._settingIds = ['notify', 'hide-when-empty', 'extra-ids'].map(k =>
            this._settings.connect(`changed::${k}`, () => this._rescan()));
        this.menu.connect('open-state-changed', (_m, open) => this._onMenuOpen(open));

        this._rescan();
    }

    _buildStaticMenu() {
        this._listSection = new PopupMenu.PopupMenuSection();
        this._emptyItem = new PopupMenu.PopupMenuItem('No 2.4GHz receiver detected', {reactive: false});
        this._otherMenu = new PopupMenu.PopupSubMenuMenuItem('Other USB input devices');
        this.menu.addMenuItem(this._listSection);
        this.menu.addMenuItem(this._emptyItem);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addMenuItem(this._otherMenu);
        const prefs = new PopupMenu.PopupMenuItem('Preferences');
        prefs.connect('activate', () => this._ext.openPreferences());
        this.menu.addMenuItem(prefs);
    }

    // ---- device discovery -------------------------------------------------

    _scheduleRescan() {
        if (this._rescanTimer) return;
        this._rescanTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESCAN_DELAY_MS, () => {
            this._rescanTimer = 0;
            this._rescan();
            return GLib.SOURCE_REMOVE;
        });
    }

    _rescan() {
        const extra = new Set(this._settings.get_strv('extra-ids').map(s => s.toLowerCase()));
        const all = scanUsbInput(this._client);
        const receivers = new Map();
        const others = [];
        for (const g of all.values()) {
            g.manual = extra.has(g.id) && !KNOWN_IDS.has(g.id) && !NAME_RE.test(g.name);
            if (KNOWN_IDS.has(g.id) || NAME_RE.test(g.name) || extra.has(g.id)) receivers.set(g.id, g);
            else others.push(g);
        }

        if (!this._firstScan && this._settings.get_boolean('notify')) {
            for (const [id, g] of receivers)
                if (!this._receivers.has(id)) Main.notify('2.4GHz receiver connected', g.name);
            for (const [id, g] of this._receivers)
                if (!receivers.has(id)) Main.notify('2.4GHz receiver removed', g.name);
        }
        this._firstScan = false;
        this._receivers = receivers;

        this._rebuildMenu(receivers, others, extra);
        this._updateStatus();
    }

    _rebuildMenu(receivers, others, extra) {
        this._listSection.removeAll();
        this._rows.clear();
        for (const g of receivers.values()) {
            const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
            const icons = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
            if (g.keyboard) icons.add_child(new St.Icon({icon_name: 'input-keyboard-symbolic', style_class: 'popup-menu-icon'}));
            if (g.mouse) icons.add_child(new St.Icon({icon_name: 'input-mouse-symbolic', style_class: 'popup-menu-icon'}));
            const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
            text.add_child(new St.Label({text: `${g.name}  (${g.id})`}));
            const status = new St.Label({style_class: 'dongle-monitor-status'});
            text.add_child(status);
            item.add_child(icons);
            item.add_child(text);
            if (g.manual) {
                const rm = new St.Button({
                    style_class: 'icon-button', can_focus: true,
                    child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
                });
                rm.connect('clicked', () => this._setExtraLater(g.id, false));
                item.add_child(rm);
            }
            this._listSection.addMenuItem(item);
            this._rows.set(g.id, {status});
        }
        this._emptyItem.visible = receivers.size === 0;

        this._otherMenu.menu.removeAll();
        for (const g of others) {
            const sw = new PopupMenu.PopupSwitchMenuItem(`${g.name}  (${g.id})`, false);
            sw.connect('toggled', () => this._setExtraLater(g.id, true));
            this._otherMenu.menu.addMenuItem(sw);
        }
        this._otherMenu.visible = others.length > 0;
    }

    // Changing the setting rebuilds the menu, so do it after the emitting signal returns.
    _setExtraLater(id, on) {
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._settings) this._setExtra(id, on);
            return GLib.SOURCE_REMOVE;
        });
    }

    _setExtra(id, on) {
        const ids = new Set(this._settings.get_strv('extra-ids'));
        if (on) ids.add(id); else ids.delete(id);
        this._settings.set_strv('extra-ids', [...ids]);   // triggers a rescan
    }

    // ---- activity tracking --------------------------------------------------

    _onEvent(_stage, event) {
        if (ACTIVITY_EVENTS.has(event.type())) {
            const dev = event.get_source_device();
            if (dev) {
                let id = this._deviceIds.get(dev);
                if (id === undefined) {
                    const vid = dev.get_vendor_id(), pid = dev.get_product_id();
                    id = vid && pid ? normId(vid, pid) : null;
                    this._deviceIds.set(dev, id);
                }
                if (id && this._receivers.has(id)) {
                    const wasActive = this._isActive(id);
                    this._lastSeen.set(id, nowMs());
                    if (!wasActive) this._updateStatus();
                    this._armIdleTimer();
                }
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _isActive(id) {
        const t = this._lastSeen.get(id);
        return t !== undefined && nowMs() - t < ACTIVE_MS;
    }

    _armIdleTimer() {
        if (this._idleTimer) return;
        this._idleTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ACTIVE_MS + 100, () => {
            this._idleTimer = 0;
            this._updateStatus();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onMenuOpen(open) {
        if (this._tick) { GLib.source_remove(this._tick); this._tick = 0; }
        if (!open) return;
        this._updateStatus();
        this._tick = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_SECONDS, () => {
            this._updateStatus();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // ---- presentation -----------------------------------------------------

    _updateStatus() {
        let anyActive = false;
        for (const [id, row] of this._rows) {
            const t = this._lastSeen.get(id);
            const active = this._isActive(id);
            anyActive ||= active;
            row.status.text = t === undefined
                ? 'Receiver plugged in · no input seen yet'
                : active ? 'Receiver plugged in · active now'
                    : `Receiver plugged in · last input ${ago(nowMs() - t)}`;
            row.status.style_class = active ? 'dongle-monitor-status-live' : 'dongle-monitor-status';
        }
        const n = this._receivers.size;
        this._count.text = n > 0 ? `${n}` : '';
        this._icon.opacity = n > 0 ? 255 : 110;
        if (anyActive) this._icon.add_style_class_name('dongle-monitor-active');
        else this._icon.remove_style_class_name('dongle-monitor-active');
        this.visible = n > 0 || !this._settings.get_boolean('hide-when-empty');
    }

    destroy() {
        if (this._stageId) global.stage.disconnect(this._stageId);
        for (const id of this._settingIds) this._settings.disconnect(id);
        this._client.disconnect(this._uevent);
        for (const k of ['_rescanTimer', '_idleTimer', '_tick'])
            if (this[k]) { GLib.source_remove(this[k]); this[k] = 0; }
        this._stageId = 0;
        this._lastSeen.clear();
        this._deviceIds.clear();
        this._client = null;
        this._settings = null;
        super.destroy();
    }
});

export default class DongleMonitorExtension extends Extension {
    enable() {
        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
