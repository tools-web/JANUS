const {contextBridge, ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('textChat', {
    initialSelection: () => ipcRenderer.invoke('solo:text:initial-selection'),
    onSelection: fn => {
        const listen = (_event,selection) => fn(selection);
        ipcRenderer.on('solo:text:selection',listen);
        return () => ipcRenderer.removeListener('solo:text:selection',listen);
    },
    listModels: input => ipcRenderer.invoke('solo:text:models', input),
    cancelModels: id => ipcRenderer.invoke('solo:text:models:cancel', id),
    modelCapabilities: input => ipcRenderer.invoke('solo:text:capabilities', input),
    cancelCapabilities: id => ipcRenderer.invoke('solo:text:capabilities:cancel', id),
    modelResidency: input => ipcRenderer.invoke('solo:text:residency', input),
    cancelResidency: id => ipcRenderer.invoke('solo:text:residency:cancel', id),
    listProfiles: () => ipcRenderer.invoke('solo:text:profiles'),
    start: input => ipcRenderer.invoke('solo:text:start', input),
    stop: id => ipcRenderer.invoke('solo:text:stop', id),
    onEvent: cb => {
        const listener = (_, value) => cb(value);
        ipcRenderer.on('solo:text:event', listener);
        return () => ipcRenderer.removeListener('solo:text:event', listener);
    },
});
