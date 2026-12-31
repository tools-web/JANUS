// Keep the input usable during a first import. An old request must never open
// a dialog in a different project or bring back a dialog dismissed with Escape.
export function deferredDialogs(context, report) {
    let latest = 0;
    function bind(load, key) {
        let open;
        return async (...args) => {
            const request = ++latest, origin = context();
            try {
                open ??= (await load())[key];
                if (request === latest && origin === context()) return await open(...args);
            } catch (error) {
                if (request === latest && origin === context()) report(error);
            }
        };
    }
    return { bind, cancel() { latest++; } };
}
