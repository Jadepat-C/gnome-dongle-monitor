import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class WirelessBatteryPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        const switchRow = (group, key, title, subtitle = '') => {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', 0);
            group.add(row);
        };
        const spinRow = (group, key, title, lower, upper, step, subtitle = '') => {
            const row = new Adw.SpinRow({title, subtitle,
                adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 5})});
            settings.bind(key, row, 'value', 0);
            group.add(row);
        };

        const where = new Adw.PreferencesGroup({title: 'Where to show batteries',
            description: 'Any combination. They all show the same devices.'});
        page.add(where);
        switchRow(where, 'show-tray', 'System tray indicators',
            'Icons in the top-right cluster next to Wi-Fi and volume. Click opens the quick settings menu.');
        switchRow(where, 'show-card', 'Quick Settings card',
            'iOS-style card with a ring per device, inside the quick settings menu.');
        switchRow(where, 'show-buttons', 'Separate top bar buttons',
            'One button per device, each with its own menu.');

        const look = new Adw.PreferencesGroup({title: 'Indicator appearance'});
        page.add(look);
        switchRow(look, 'show-percentage', 'Show percentage');
        switchRow(look, 'show-bar', 'Show battery bar', 'Fills with the battery level and changes color with it.');

        const styles = ['horizontal', 'vertical', 'ring'];
        const style = new Adw.ComboRow({title: 'Battery bar style',
            model: new Gtk.StringList({strings: ['Horizontal bar', 'Vertical bar', 'Circle around the icon']})});
        style.selected = Math.max(0, styles.indexOf(settings.get_string('bar-style')));
        style.connect('notify::selected', () => settings.set_string('bar-style', styles[style.selected]));
        settings.bind('show-bar', style, 'sensitive', 0);
        look.add(style);

        const bat = new Adw.PreferencesGroup({title: 'Battery levels',
            description: 'Above the medium level the indicator is green.'});
        page.add(bat);
        spinRow(bat, 'medium-threshold', 'Medium battery, yellow at or below (%)', 10, 90, 5);
        spinRow(bat, 'low-threshold', 'Low battery, red at or below (%)', 5, 50, 5,
            'Also the level that triggers the low-battery notification.');
        switchRow(bat, 'notify', 'Notify when a battery is low');
        spinRow(bat, 'poll-minutes', 'Minutes between 2.4GHz queries', 1, 60, 1,
            'Each query briefly wakes the receiver; longer is gentler on device batteries.');
    }
}
