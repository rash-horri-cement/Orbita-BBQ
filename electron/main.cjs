const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    height: 940,
    minWidth: 980,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#f2f5f7',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs')
    }
  });
  win.loadFile(path.join(__dirname, '..', 'www', 'index.html'));
  win.once('ready-to-show', () => win.show());
}

ipcMain.handle('orbita:print-receipt', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return { ok: false, error: 'پنجره برنامه در دسترس نیست.' };

  try {
    const printers = await win.webContents.getPrintersAsync();
    if (!printers.length) return { ok: false, error: 'هیچ چاپگری در ویندوز شناسایی نشده است.' };
    const printer = printers.find(item => item.isDefault) || printers[0];

    return await new Promise(resolve => {
      win.webContents.print({
        silent: true,
        printBackground: true,
        deviceName: printer.name,
        margins: { marginType: 'none' },
        pageSize: { width: 80000, height: 250000 }
      }, (success, failureReason) => {
        if (success) resolve({ ok: true, printer: printer.name });
        else resolve({ ok: false, error: failureReason || 'ویندوز چاپ را نپذیرفت.' });
      });
    });
  } catch (error) {
    return { ok: false, error: error?.message || 'خطا در ارتباط با چاپگر.' };
  }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});