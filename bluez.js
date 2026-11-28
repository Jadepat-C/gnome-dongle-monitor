// Battery levels of connected Bluetooth devices, straight from BlueZ
// (org.bluez.Battery1 on each Device1 object). Event driven: no polling.
// Uses only Gio/GLib so it can be tested outside gnome-shell.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const KIND_BY_ICON = {
    'input-keyboard': 'keyboard',
    'input-mouse': 'mouse',
    'input-tablet': 'mouse',
    'input-gaming': 'gamepad',
    'audio-headset': 'headphones',
    'audio-headphones': 'headphones',
    'phone': 'phone',
};

const prop = (iface, name) => iface.get_cached_property(name)?.unpack();

export class BluezBatteries {
    constructor(onChange) {
        this._onChange = onChange;
        this._cancel = new Gio.Cancellable();
        this._mgr = null;
        this._idle = 0;
        this._ids = [];
    }

    start() {
        Gio.DBusObjectManagerClient.new_for_bus(
            Gio.BusType.SYSTEM, Gio.DBusObjectManagerClientFlags.NONE,
            'org.bluez', '/', null, this._cancel,
            (_src, res) => {
                if (this._cancel.is_cancelled()) return;
                try {
                    this._mgr = Gio.DBusObjectManagerClient.new_for_bus_finish(res);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.log(`dongle-battery: BlueZ not available: ${e.message}`);
                    return;
                }
                for (const s of ['object-added', 'object-removed', 'interface-added',
                    'interface-removed', 'interface-proxy-properties-changed'])
                    this._ids.push(this._mgr.connect(s, () => this._schedule()));
                this._schedule();
            });
    }

    stop() {
        this._cancel.cancel();
        if (this._idle) GLib.source_remove(this._idle);
        this._idle = 0;
        for (const id of this._ids) this._mgr?.disconnect(id);
        this._ids = [];
        this._mgr = null;
    }

    // Connected devices that report a battery level.
    devices() {
        const out = [];
        for (const obj of this._mgr?.get_objects() ?? []) {
            const dev = obj.get_interface('org.bluez.Device1');
            const bat = obj.get_interface('org.bluez.Battery1');
            if (!dev || !bat || !prop(dev, 'Connected')) continue;
            const pct = prop(bat, 'Percentage');
            if (typeof pct !== 'number' || pct > 100) continue;
            const icon = prop(dev, 'Icon') ?? '';
            out.push({
                id: `bt:${obj.get_object_path()}`,
                name: prop(dev, 'Alias') ?? prop(dev, 'Name') ?? 'Bluetooth device',
                kind: KIND_BY_ICON[icon] ?? 'bluetooth',
                source: 'bluetooth',
                addr: (prop(dev, 'Address') ?? '').toLowerCase(),
                status: 'ok',
                battery: pct,
            });
        }
        return out;
    }

    _schedule() {
        if (this._idle || this._cancel.is_cancelled()) return;
        this._idle = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            this._idle = 0;
            this._onChange();
            return GLib.SOURCE_REMOVE;
        });
    }
}
