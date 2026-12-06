const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('solo', {
    invoke: (method, options) => ipcRenderer.invoke('solo:review', method, options),
});
