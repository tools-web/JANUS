import { errorToast } from './ui.js';

// Opening the workspace should not evaluate the settings pages or their
// dependencies. Keep only the latest navigation intent during the first import.
let pages, load, pending, prepare, archiveActions;

export function setArchiveActions(actions) {
    archiveActions = actions;
    pages?.setArchiveActions(actions);
}

export function setDraftExportPreparation(callback) {
    prepare = callback;
    pages?.setDraftExportPreparation(callback);
}
export function settingsOpen() {
    return Boolean(pending || pages?.settingsOpen());
}
export function closeSettings(instant) {
    pending = null;
    pages?.closeSettings(instant);
}
export function openSettings(page = 'general', banner) {
    if (pages) return pages.openSettings(page, banner);
    pending = { page, banner };
    if (load) return;
    load = import('./settings.js').then(module => {
        pages = module;
        if (archiveActions) pages.setArchiveActions(archiveActions);
        if (prepare) pages.setDraftExportPreparation(prepare);
        const next = pending;
        pending = null;
        if (next) pages.openSettings(next.page, next.banner);
    }).catch(error => {
        pending = null;
        errorToast(error);
    }).finally(() => { load = null; });
}
