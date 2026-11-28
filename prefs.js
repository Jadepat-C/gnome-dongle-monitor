import Adw from 'gi://Adw';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const ID_RE = /^[0-9a-f]{4}:[0-9a-f]{4}$/;

export default class DongleMonitorPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        const general = new Adw.PreferencesGroup({title: 'General'});
        page.add(general);

        const notify = new Adw.SwitchRow({title: 'Notify when a receiver is plugged in or removed'});
        settings.bind('notify', notify, 'active', 0);
        general.add(notify);

        const hide = new Adw.SwitchRow({title: 'Hide the indicator when no receiver is plugged in'});
        settings.bind('hide-when-empty', hide, 'active', 0);
        general.add(hide);

        const extra = new Adw.PreferencesGroup({
            title: 'Additional receivers',
            description: 'Receivers are detected automatically by name. Devices that cannot be told ' +
                'apart from a wired one (for example a keyboard that uses the same USB ID for its ' +
                'dongle) can be added here as vendor:product IDs, comma separated. The indicator ' +
                'menu can also add them for you.',
        });
        page.add(extra);

        const row = new Adw.EntryRow({title: 'USB IDs (e.g. 0b05:1b04, 046d:c52b)'});
        row.set_text(settings.get_strv('extra-ids').join(', '));
        row.connect('changed', () => {
            const ids = row.get_text().toLowerCase().split(/[\s,;]+/).filter(s => ID_RE.test(s));
            settings.set_strv('extra-ids', [...new Set(ids)]);
        });
        extra.add(row);
    }
}
