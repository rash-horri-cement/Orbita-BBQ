const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
function createWindow() {
  const win = new BrowserWindow({width:1440,icon:path.join(__dirname,'..','build','icon.ico'),height:940,minWidth:980,minHeight:680,show:false,autoHideMenuBar:true,backgroundColor:'#f2f5f7',webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,preload:path.join(__dirname,'preload.cjs')}});
  win.loadFile(path.join(__dirname,'..','www','index.html'));
  win.once('ready-to-show',()=>win.show());
}
function physicalPrinters(printers){const virtual=/pdf|xps|onenote|fax|document writer|print to file/i;return(printers||[]).filter(p=>!virtual.test(p.name||''));}
ipcMain.handle('orbita:get-printers',async event=>{
  try{const win=BrowserWindow.fromWebContents(event.sender);if(!win||win.isDestroyed())return{ok:false,error:'پنجره برنامه در دسترس نیست.'};const printers=physicalPrinters(await win.webContents.getPrintersAsync()).map(p=>({name:p.name,isDefault:!!p.isDefault,status:p.status}));return printers.length?{ok:true,printers}:{ok:false,error:'هیچ چاپگر فیزیکی پیدا نشد. چاپگر حرارتی را در ویندوز نصب و روشن کنید.'};}
  catch(error){return{ok:false,error:error?.message||'خطا در دریافت فهرست چاپگرها.'};}
});
ipcMain.handle('orbita:print-receipt',async(event,printerName)=>{
  const win=BrowserWindow.fromWebContents(event.sender);if(!win||win.isDestroyed())return{ok:false,error:'پنجره برنامه در دسترس نیست.'};
  try{
    const printers=physicalPrinters(await win.webContents.getPrintersAsync()),printer=printers.find(p=>p.name===printerName);
    if(!printer)return{ok:false,error:'چاپگر انتخاب‌شده دیگر در دسترس نیست. فهرست چاپگرها را دوباره بررسی کنید.'};
    const metrics=await win.webContents.executeJavaScript("(()=>{const r=document.querySelector('#receipt .receipt-paper');return r?{height:r.scrollHeight,width:r.scrollWidth}:null})()");
    if(!metrics||!metrics.height)return{ok:false,error:'فیش ساخته نشده یا محتوای فیش خالی است.'};
    const pageHeight=Math.max(100000,Math.min(1500000,Math.ceil(metrics.height*264.5833+8000)));
    return await new Promise(resolve=>win.webContents.print({silent:true,printBackground:true,deviceName:printer.name,margins:{marginType:'none'},pageSize:{width:80000,height:pageHeight}},(success,failureReason)=>resolve(success?{ok:true,printer:printer.name}:{ok:false,error:failureReason||'ویندوز چاپ را نپذیرفت.'})));
  }catch(error){return{ok:false,error:error?.message||'خطا در ارتباط با چاپگر.'};}
});
app.whenReady().then(()=>{createWindow();app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)createWindow();});});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
