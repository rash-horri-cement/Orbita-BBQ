const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('orbitaPrinter', {
  getPrinters: () => ipcRenderer.invoke('orbita:get-printers'),
  configureCloudSync: (config, ownerPassword) => ipcRenderer.invoke('orbita:configure-cloud-sync', config, ownerPassword),
  getCloudSyncStatus: () => ipcRenderer.invoke('orbita:get-cloud-sync-status'),
  syncNow: () => ipcRenderer.invoke('orbita:sync-now'),
  backupLocalData: (rawData) => ipcRenderer.sendSync('orbita:backup-local-data', rawData),
  loadLocalData: (rawFallback) => ipcRenderer.sendSync('orbita:load-local-data', rawFallback),
  saveLocalData: (rawData) => ipcRenderer.sendSync('orbita:save-local-data', rawData),
  queueInitialSync: () => ipcRenderer.sendSync('orbita:queue-initial-sync'),
  getPendingSyncEvents: (limit = 50) => ipcRenderer.sendSync('orbita:get-pending-sync-events', limit),
  markSyncEventDelivered: (eventId) => ipcRenderer.sendSync('orbita:sync-event-delivered', eventId),
  markSyncEventFailed: (eventId, message) => ipcRenderer.sendSync('orbita:sync-event-failed', eventId, message),
  refocus: () => ipcRenderer.send('orbita:refocus'),
  printReceipt: (printerName, receiptHtml) => ipcRenderer.invoke('orbita:print-receipt', printerName, receiptHtml)
});
