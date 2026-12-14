const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('orbitaPrinter', {
  printReceipt: () => ipcRenderer.invoke('orbita:print-receipt')
});
