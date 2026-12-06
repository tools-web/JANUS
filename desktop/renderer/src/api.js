export async function call(method, ...args) {
    try {
        return (await window.solo.invoke(method, ...args));
    }
    catch (e) {
        throw new Error(String(e?.message ?? e).replace(/^Error invoking remote method 'solo': (Error: )?/, ''));
    }
}
export const onEvent = (cb) => window.solo.on(cb);
export const platform = () => window.solo.platform;
export const pathForFile = (f) => window.solo.pathForFile(f);
