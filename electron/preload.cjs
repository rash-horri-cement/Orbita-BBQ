const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('orbitaPrinter', {
  getPrinters: () => ipcRenderer.invoke('orbita:get-printers'),
  backupLocalData: (rawData) => ipcRenderer.invoke('orbita:backup-local-data', rawData),
  refocus: () => ipcRenderer.send('orbita:refocus'),
  printReceipt: (printerName, receiptHtml) => ipcRenderer.invoke('orbita:print-receipt', printerName, receiptHtml)
});
