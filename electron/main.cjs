const { app, BrowserWindow, ipcMain, safeStorage } = require('electron');
const path = require('node:path');
const fsSync = require('node:fs');
const { createLocalStore } = require('./database.cjs');
const { createCloudSync, normalizeConfig } = require('./cloud-sync.cjs');
const { verifyOwnerPassword } = require('./security.cjs');
let localStore = null;
let cloudSync = null;
let cloudSyncStatus = { state: 'not-configured', detail: '' };
const cloudConfigPath = () => path.join(app.getPath('userData'), 'cloud-sync.enc');
function readCloudConfig() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    const encrypted = fsSync.readFileSync(cloudConfigPath());
    return JSON.parse(safeStorage.decryptString(encrypted));
  } catch { return null; }
}
function createWindow() {
  const win = new BrowserWindow({width:1440,icon:path.join(__dirname,'..','build','icon.ico'),height:940,minWidth:980,minHeight:680,show:false,autoHideMenuBar:true,backgroundColor:'#f2f5f7',webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,preload:path.join(__dirname,'preload.cjs')}});
  win.loadFile(path.join(__dirname,'..','www','index.html'));
  win.once('ready-to-show',()=>win.show());
}
function physicalPrinters(printers){const virtual=/pdf|xps|onenote|fax|document writer|print to file/i;return(printers||[]).filter(p=>!virtual.test(p.name||''));}
ipcMain.handle('orbita:configure-cloud-sync', async (_event, input, ownerPassword) => {
  try {
    if (!localStore || !verifyOwnerPassword(localStore.load(null), ownerPassword)) return { ok: false, error: 'رمز مالک معتبر نیست.' };
    const config = normalizeConfig(input);
    if (!config) return { ok: false, error: 'نشانی امن سرور یا کلید دستگاه معتبر نیست.' };
    if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: 'رمزگذاری امن سیستم‌عامل در دسترس نیست؛ کلید دستگاه ذخیره نشد.' };
    const file = cloudConfigPath();
    const temp = file + '.tmp';
    const encrypted = safeStorage.encryptString(JSON.stringify(config));
    fsSync.writeFileSync(temp, encrypted, { flag: 'w', mode: 0o600 });
    fsSync.renameSync(temp, file);
    cloudSync?.start();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error?.message || 'ذخیره تنظیمات اتصال امن ناموفق بود.' };
  }
});
ipcMain.handle('orbita:get-cloud-sync-status', () => cloudSyncStatus);
ipcMain.handle('orbita:sync-now', async () => cloudSync ? await cloudSync.syncOnce() : { state: 'not-ready' });
ipcMain.on('orbita:refocus',event=>{const win=BrowserWindow.fromWebContents(event.sender);if(win&&!win.isDestroyed()){win.blur();win.focus();}});
ipcMain.handle('orbita:get-printers',async event=>{
  try{const win=BrowserWindow.fromWebContents(event.sender);if(!win||win.isDestroyed())return{ok:false,error:'پنجره برنامه در دسترس نیست.'};const printers=physicalPrinters(await win.webContents.getPrintersAsync()).map(p=>({name:p.name,isDefault:!!p.isDefault,status:p.status}));return printers.length?{ok:true,printers}:{ok:false,error:'هیچ چاپگر فیزیکی پیدا نشد. چاپگر حرارتی را در ویندوز نصب و روشن کنید.'};}
  catch(error){return{ok:false,error:error?.message||'خطا در دریافت فهرست چاپگرها.'};}
});
ipcMain.on('orbita:load-local-data',(event,rawFallback)=>{
  try{
    if(!localStore)throw new Error('پایگاه داده محلی آماده نیست.');
    event.returnValue={ok:true,raw:localStore.load(rawFallback)};
  }catch(error){event.returnValue={ok:false,error:error?.message||'خواندن پایگاه داده محلی ناموفق بود.'};}
});
ipcMain.on('orbita:queue-initial-sync',(event)=>{try{if(!localStore)throw new Error('پایگاه داده محلی آماده نیست.');event.returnValue={ok:true,queued:localStore.queueInitialSync()};}catch(error){event.returnValue={ok:false,error:error?.message||'آماده‌سازی همگام‌سازی اولیه ناموفق بود.'};}});
ipcMain.on('orbita:get-pending-sync-events',(event,limit)=>{try{if(!localStore)throw new Error('پایگاه داده محلی آماده نیست.');event.returnValue={ok:true,...localStore.getPendingSyncEvents(limit)};}catch(error){event.returnValue={ok:false,error:error?.message||'خواندن صف همگام‌سازی ناموفق بود.'};}});
ipcMain.on('orbita:sync-event-delivered',(event,eventId)=>{try{if(!localStore)throw new Error('پایگاه داده محلی آماده نیست.');event.returnValue={ok:true,updated:localStore.markSyncEventDelivered(eventId)};}catch(error){event.returnValue={ok:false,error:error?.message||'ثبت همگام‌سازی ناموفق بود.'};}});
ipcMain.on('orbita:sync-event-failed',(event,eventId,message)=>{try{if(!localStore)throw new Error('پایگاه داده محلی آماده نیست.');event.returnValue={ok:true,updated:localStore.markSyncEventFailed(eventId,message)};}catch(error){event.returnValue={ok:false,error:error?.message||'ثبت خطای همگام‌سازی ناموفق بود.'};}});
ipcMain.on('orbita:save-local-data',(event,rawData)=>{
  try{
    if(!localStore)throw new Error('پایگاه داده محلی آماده نیست.');
    localStore.save(rawData);
    event.returnValue={ok:true};
  }catch(error){event.returnValue={ok:false,error:error?.message||'ذخیره پایگاه داده محلی ناموفق بود.'};}
});
ipcMain.on('orbita:backup-local-data',(event,source)=>{
  try{
    if(typeof source!=='string'||!source.trim()||source.length>10*1024*1024)throw new Error('داده پشتیبان خالی یا بیش از حد بزرگ است.');
    const parsed=JSON.parse(source);
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||!Array.isArray(parsed.menu)||!Array.isArray(parsed.orders)||!Array.isArray(parsed.expenses)||!parsed.settings||typeof parsed.settings!=='object')throw new Error('ساختار اطلاعات محلی برای پشتیبان‌گیری معتبر نیست.');
    const dir=path.join(app.getPath('userData'),'backups');
    fsSync.mkdirSync(dir,{recursive:true});
    const stamp=new Date().toISOString().replace(/[:.]/g,'-');
    const file=path.join(dir,'orbita-bbq-local-'+stamp+'.json');
    const temp=file+'.tmp';
    fsSync.writeFileSync(temp,source,{encoding:'utf8',flag:'wx'});
    fsSync.renameSync(temp,file);
    const entries=fsSync.readdirSync(dir).filter(name=>/^orbita-bbq-local-.*\.json$/.test(name)).sort().reverse();
    for(const name of entries.slice(30)){try{fsSync.unlinkSync(path.join(dir,name));}catch{}}
    event.returnValue={ok:true,fileName:path.basename(file),directory:dir};
  }catch(error){event.returnValue={ok:false,error:error?.message||'ساخت نسخه پشتیبان ناموفق بود.'};}
});
ipcMain.handle('orbita:print-receipt',async(event,printerName,receiptHtml)=>{
  const parent=BrowserWindow.fromWebContents(event.sender);
  if(!parent||parent.isDestroyed())return{ok:false,error:'پنجره برنامه در دسترس نیست.'};
  let printWin;
  try{
    if(typeof receiptHtml!=='string'||!receiptHtml.trim()||receiptHtml.length>200000)return{ok:false,error:'محتوای فیش معتبر نیست.'};
    const printers=physicalPrinters(await parent.webContents.getPrintersAsync());
    const printer=printers.find(p=>p.name===printerName);
    if(!printer)return{ok:false,error:'چاپگر انتخاب‌شده در ویندوز پیدا نشد. نام چاپگر را دوباره انتخاب کنید.'};
    const paperWidth=Math.max(58,Math.min(80,Number(receiptHtml.match(/data-paper-width="(\d+)"/)?.[1]||80)));
    const html='<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+
      '*{box-sizing:border-box}html,body{margin:0;padding:0;width:'+paperWidth+'mm;background:#fff;color:#000;font-family:Tahoma,Arial,sans-serif}body{direction:rtl}.receipt-paper{display:block;min-width:0;margin:0 auto;background:#fff;color:#000;font-family:Tahoma,Arial,sans-serif;direction:rtl;box-sizing:border-box}.receipt-paper *{box-sizing:border-box;max-width:100%;min-width:0;white-space:normal;overflow-wrap:anywhere;word-break:normal}.r-center{text-align:center}.r-title{font-size:var(--receipt-title-size,20px);font-weight:bold;margin:0 0 8px}.r-sub{font-size:14px;margin-bottom:11px}.r-line{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:4px;margin:var(--receipt-row-gap,2mm) 0;line-height:inherit}.r-line span,.r-line b{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}.r-items{width:100%;max-width:100%;min-width:0;table-layout:fixed;border-collapse:collapse;direction:rtl;margin:9px 0}.r-items th,.r-items td{font-family:Tahoma,Arial,sans-serif;font-size:var(--receipt-table-font-size,11px);padding:7px 2px;border-bottom:1px dashed #888;text-align:right;vertical-align:top;white-space:normal;overflow-wrap:anywhere;word-break:normal}.r-items th{font-weight:bold;border-bottom:1px solid #222}.r-items .r-qty{text-align:center}.r-items .r-item-price{text-align:left;font-weight:normal}.r-product-name{white-space:normal;overflow-wrap:anywhere}.layout-description .r-items col:nth-child(1){width:64%!important}.layout-description .r-items col:nth-child(2){width:14%!important}.layout-description .r-items col:nth-child(3){width:22%!important}.layout-amount .r-items col:nth-child(1){width:42%!important}.layout-amount .r-items col:nth-child(2){width:14%!important}.layout-amount .r-items col:nth-child(3){width:44%!important}.r-feed-space{display:block;width:100%;height:50mm;min-height:50mm}.r-rule{display:var(--rule-display,block)}.r-thanks{display:var(--thanks-display,block)}.r-note{display:var(--note-display,block)}.r-footer-detail{display:block;width:100%;text-align:center;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;line-height:1.9;margin:3px 0;font-size:11px}.r-rule{border-top:1px dashed #222;margin:10px 0;height:0}.r-total{font-size:15px;font-weight:bold;border-top:1px solid #222;padding-top:10px}.r-note{margin:10px 0;line-height:1.8;overflow-wrap:anywhere}.r-thanks{font-weight:bold;margin:14px 0 10px;font-size:13px}.r-footer-detail{display:block;width:100%;text-align:center;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;line-height:1.9;margin:3px 0;font-size:11px} .r-custom-footer{display:block;width:100%;text-align:center;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;line-height:1.9;margin:5px 0;font-size:11px}@page{size:'+paperWidth+'mm auto;margin:0}</style></head><body>'+receiptHtml+'</body></html>';
    printWin=new BrowserWindow({show:false,width:420,height:900,backgroundColor:'#ffffff',autoHideMenuBar:true,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}});
    await printWin.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
    const metrics=await printWin.webContents.executeJavaScript("(()=>{const r=document.querySelector('.receipt-paper');return r?{height:r.scrollHeight,text:r.innerText.trim()}:null})()");
    if(!metrics||!metrics.height||!metrics.text)return{ok:false,error:'فیش برای چاپ خالی است.'};
    const pageHeight=Math.max(100000,Math.min(1500000,Math.ceil(metrics.height*264.5833)));
    const doPrint=options=>new Promise(resolve=>printWin.webContents.print(options,(success,failureReason)=>resolve({success,failureReason})));
    let result=await doPrint({silent:true,printBackground:true,deviceName:printer.name,margins:{marginType:'none'},pageSize:{width:paperWidth*1000,height:pageHeight}});
    if(!result.success){
      result=await doPrint({silent:true,printBackground:true,deviceName:printer.name,margins:{marginType:'none'},usePrinterDefaultPageSize:true});
    }
    if(!result.success)return{ok:false,error:result.failureReason||'ویندوز دستور چاپ را نپذیرفت. تنظیم اندازه کاغذ چاپگر را بررسی کنید.'};
    return{ok:true,printer:printer.name};
  }catch(error){return{ok:false,error:error?.message||'خطا در ساخت پنجره چاپ یا ارتباط با چاپگر.'};}
  finally{if(printWin&&!printWin.isDestroyed())printWin.close();}
});
app.whenReady().then(()=>{
  try {
    localStore=createLocalStore(path.join(app.getPath('userData'),'orbita-bbq.sqlite'));
    cloudSync=createCloudSync({
      store: localStore,
      getConfig: async () => readCloudConfig(),
      onStatus: status => { cloudSyncStatus = status; }
    });
    cloudSync.start();
  } catch(error) {
    console.error('Orbita local database/cloud sync initialization failed:',error);
  }
  createWindow();
  app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)createWindow();});
});
app.on('before-quit',()=>{cloudSync?.stop();try{localStore?.close();}catch{}});

app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
