// 预加载脚本：只把最小的通信接口暴露给界面（界面里没有 Node 权限）
const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('solo', {
  invoke: (method, ...args) => ipcRenderer.invoke('solo', method, ...args),
  on: cb => {
    const h = (_e, ev) => cb(ev)
    ipcRenderer.on('solo:event', h)
    return () => ipcRenderer.removeListener('solo:event', h)
  },
  /** 拖进窗口的文件的真实路径 */
  pathForFile: file => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  platform: process.platform,
})
