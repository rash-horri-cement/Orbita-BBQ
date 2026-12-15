const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('orbitaPrinter', {
  getPrinters: () => ipcRenderer.invoke('orbita:get-printers'),
  backupLocalData: (rawData) => ipcRenderer.sendSync('orbita:backup-local-data', rawData),
  loadLocalData: (rawFallback) => ipcRenderer.sendSync('orbita:load-local-data', rawFallback),
  saveLocalData: (rawData) => ipcRenderer.sendSync('orbita:save-local-data', rawData),
  refocus: () => ipcRenderer.send('orbita:refocus'),
  printReceipt: (printerName, receiptHtml) => ipcRenderer.invoke('orbita:print-receipt', printerName, receiptHtml)
});
