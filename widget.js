// UI building blocks: tray indicator, icon+meter+percentage chip, Quick Settings card.
import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {levelColor, levelOf, paintBar, paintRing} from './draw.js';

const PER_ROW = 4;
const TILE_RING = 52;
const SIZES = {horizontal: [26, 9], vertical: [9, 18], ring: [26, 26]};

const levelClass = (pct, th) => ({low: 'dongle-battery-low', medium: 'dongle-battery-medium'}[levelOf(pct, th)] ?? '');

// ---- one meter: horizontal bar, vertical bar, or ring (around the icon) ------------------------

const Meter = GObject.registerClass(
class Meter extends St.DrawingArea {
    _init() {
        super._init({y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.CENTER,
            x_expand: true, y_expand: true});
        this._style = 'horizontal';
        this._pct = 0;
        this._color = [1, 1, 1];
        this.set_size(...SIZES.horizontal);
        this.connect('repaint', area => this._paint(area));
    }

    setMeter(style, pct, color) {
        if (style !== this._style) {
            this._style = style;
            this.set_size(...SIZES[style]);
        }
        this._pct = pct;
        this._color = color;
        this.queue_repaint();
    }

    _paint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        if (this._style === 'ring') paintRing(cr, w, h, this._pct, this._color, 2.2);
        else paintBar(cr, w, h, this._pct, this._color, this._style === 'vertical');
        cr.$dispose();
    }
});

// ---- icon + optional meter + optional percentage: shared by tray indicators and buttons -----------

// opts = {th: {low, medium}, showPct: bool, barStyle: null | 'horizontal' | 'vertical' | 'ring'}
export const BatteryChip = GObject.registerClass(
class BatteryChip extends St.BoxLayout {
    _init() {
        super._init({style_class: 'dongle-chip', y_align: Clutter.ActorAlign.CENTER});
        const holder = new St.Widget({layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER});
        this._ring = new Meter();
        this.icon = new St.Icon({style_class: 'system-status-icon', x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true});
        holder.add_child(this._ring);
        holder.add_child(this.icon);
        this._bar = new Meter();
        this._bar.x_expand = this._bar.y_expand = false;
        this.label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        this.add_child(holder);
        this.add_child(this._bar);
        this.add_child(this.label);
    }

    setDevice(rec, gicon, opts) {
        const shown = rec.status === 'ok' ? rec.battery : rec.lastGood;   // last known if unreachable
        const level = levelClass(shown, opts.th);
        const style = shown === null ? null : opts.barStyle;
        const ring = style === 'ring';

        this.icon.gicon = gicon;
        this.icon.style_class = `${ring ? 'dongle-ring-icon' : 'system-status-icon'} ${level}`;
        this.label.text = shown === null ? '' : `${shown}%`;
        this.label.style_class = level;
        this.label.visible = opts.showPct && shown !== null;

        this._ring.visible = ring;
        this._bar.visible = style === 'horizontal' || style === 'vertical';
        if (shown !== null && style) {
            const meter = ring ? this._ring : this._bar;
            meter.setMeter(style, shown, levelColor(shown, opts.th));
        }
        this.opacity = rec.status === 'ok' ? 255 : 170;
    }
});

// ---- system tray: icons in the top-right cluster (next to Wi-Fi / volume) --------------------------

export const TrayIndicator = GObject.registerClass(
class DongleTrayIndicator extends SystemIndicator {
    _init() {
        super._init();
        this._chips = new Map();
    }

    setDevices(devices, iconFor, opts) {
        const ids = new Set(devices.map(d => d.id));
        for (const [id, chip] of [...this._chips]) {
            if (ids.has(id)) continue;
            chip.destroy();
            this._chips.delete(id);
        }
        for (const d of devices) {
            let chip = this._chips.get(d.id);
            if (!chip) {
                chip = new BatteryChip();
                this._chips.set(d.id, chip);
                this.add_child(chip);
            }
            chip.setDevice(d, iconFor(d), opts);
        }
        this.visible = devices.length > 0;
    }
});

// ---- Quick Settings card: iOS/macOS-widget style, one progress ring per device -----------------------

const Tile = GObject.registerClass(
class BatteryTile extends St.BoxLayout {
    _init() {
        super._init({orientation: Clutter.Orientation.VERTICAL, x_expand: true,
            x_align: Clutter.ActorAlign.CENTER, style_class: 'dongle-tile'});
        this._pct = null;
        this._color = [1, 1, 1];

        const holder = new St.Widget({layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER, width: TILE_RING, height: TILE_RING});
        this._ring = new St.DrawingArea({x_expand: true, y_expand: true});
        this._ring.connect('repaint', area => {
            const cr = area.get_context();
            const [w, h] = area.get_surface_size();
            paintRing(cr, w, h, this._pct, this._color, 5);
            cr.$dispose();
        });
        this._icon = new St.Icon({icon_size: 22, x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true});
        holder.add_child(this._ring);
        holder.add_child(this._icon);
        this.add_child(holder);

        this._label = new St.Label({style_class: 'dongle-tile-pct', x_align: Clutter.ActorAlign.CENTER});
        this._name = new St.Label({style_class: 'dongle-tile-name', x_align: Clutter.ActorAlign.CENTER});
        this._name.clutter_text.ellipsize = 3;   // Pango.EllipsizeMode.END
        this.add_child(this._label);
        this.add_child(this._name);
    }

    setDevice(rec, gicon, th) {
        const shown = rec.status === 'ok' ? rec.battery : rec.lastGood;
        this._pct = shown;
        this._color = shown === null ? [1, 1, 1] : levelColor(shown, th);
        this._icon.gicon = gicon;
        this._label.text = shown === null ? '--' : `${shown}%`;
        this._name.text = rec.name;
        this.opacity = rec.status === 'ok' ? 255 : 150;
        this._ring.queue_repaint();
    }

    setPlaceholder() {
        this.opacity = 0;
        this._label.text = ' ';
        this._name.text = ' ';
    }
});

export const BatteryWidget = GObject.registerClass(
class BatteryWidget extends St.BoxLayout {
    _init() {
        super._init({orientation: Clutter.Orientation.VERTICAL, style_class: 'dongle-widget',
            x_expand: true});
        this.add_child(new St.Label({text: 'Batteries', style_class: 'dongle-widget-title'}));
        this._rows = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        this.add_child(this._rows);
        this._sig = '';
        this._tiles = [];
        this.visible = false;
    }

    // devices: array of records; iconFor(rec) -> Gio.Icon; th = {low, medium}
    setDevices(devices, iconFor, th) {
        this.visible = devices.length > 0;
        const sig = devices.map(d => d.id).join('|');
        if (sig === this._sig) {
            // Same devices: refresh the existing tiles instead of rebuilding (no flicker).
            devices.forEach((d, i) => this._tiles[i].setDevice(d, iconFor(d), th));
            return;
        }
        this._sig = sig;
        this._tiles = [];
        this._rows.destroy_all_children();
        for (let i = 0; i < devices.length; i += PER_ROW) {
            const row = new St.BoxLayout({x_expand: true, style_class: 'dongle-row'});
            const chunk = devices.slice(i, i + PER_ROW);
            for (let j = 0; j < PER_ROW; j++) {
                const tile = new Tile();
                if (chunk[j]) { tile.setDevice(chunk[j], iconFor(chunk[j]), th); this._tiles.push(tile); }
                else tile.setPlaceholder();
                row.add_child(tile);
            }
            this._rows.add_child(row);
        }
    }
});
