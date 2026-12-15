'use strict';
let ownerSession = null;
const $ = id => document.getElementById(id);
const fmt = value => Number(value || 0).toLocaleString('fa-IR', { maximumFractionDigits: 0 });
function businessDate(date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const part = type => parts.find(item => item.type === type)?.value || '';
  return part('year') + '-' + part('month') + '-' + part('day');
}
function setMessage(id, text, kind='') { const el=$(id); el.textContent=text; el.className='message'+(kind?' '+kind:''); }
function showLogin() { ownerSession=null; $('dashboardView').classList.add('hidden'); $('loginView').classList.remove('hidden'); $('ownerToken').value=''; }
function showDashboard() { $('loginView').classList.add('hidden'); $('dashboardView').classList.remove('hidden'); }
async function api(path, options={}) {
  const headers = { accept:'application/json', ...(options.headers||{}) };
  if(ownerSession) headers.authorization='Bearer '+ownerSession;
  if(options.body) headers['content-type']='application/json';
  const response=await fetch(path,{...options,headers,cache:'no-store'});
  const data=await response.json().catch(()=>({error:'پاسخ سرور قابل خواندن نیست.'}));
  if(response.status===401){showLogin();throw new Error('نشست شما منقضی شده است؛ دوباره وارد شوید.');}
  if(!response.ok)throw new Error(data.error||'ارتباط با سرور ناموفق بود.');
  return data;
}
$('loginForm').addEventListener('submit',async event=>{
  event.preventDefault();
  const token=$('ownerToken').value.trim();
  if(token.length<24){setMessage('loginMessage','رمز ورود معتبر نیست.','error');return;}
  const button=event.submitter;button.disabled=true;setMessage('loginMessage','در حال بررسی دسترسی...');
  try{
    const result=await api('/v1/owner/session',{method:'POST',body:JSON.stringify({ownerToken:token})});
    ownerSession=result.accessToken;
    $('ownerToken').value='';
    showDashboard();
    const now=new Date(),today=businessDate(now);$('toDate').value=today;$('fromDate').value=today.slice(0,7)+'-01';
    await refreshDashboard();
    setMessage('dashboardMessage','ورود موفق؛ دسترسی شما فقط‌خواندنی است.','success');
  }catch(error){ownerSession=null;$('ownerToken').value='';setMessage('loginMessage',error.message,'error');}
  finally{button.disabled=false;}
});
async function loadSummary(){
  const from=$('fromDate').value,to=$('toDate').value;
  if(!from||!to||from>to)throw new Error('بازه تاریخ را صحیح انتخاب کنید.');
  const result=await api('/v1/owner/summary?from='+encodeURIComponent(from)+'&to='+encodeURIComponent(to));
  $('grossTotal').textContent=fmt(result.gross_total);
  $('activeCount').textContent=fmt(result.active_receipt_count);
  $('cashTotal').textContent=fmt(result.cash_total);
  $('cardTotal').textContent=fmt(result.card_total);
  $('expenseTotal').textContent=fmt(result.expense_total);
  $('netTotal').textContent=fmt(result.net_total);
  $('receiptCount').textContent=fmt(result.receipt_count);
  $('cancelledValue').textContent=fmt(result.cancelled_count);
  $('cancelledCount').textContent='لغوشده: '+fmt(result.cancelled_count);
}
async function loadInventory(){
  const result=await api('/v1/owner/inventory');
  $('inventoryUpdated').textContent=result.updatedAt?'آخرین دریافت: '+new Date(result.updatedAt).toLocaleString('fa-IR'):'';
  if(!result.available){$('inventoryContent').innerHTML='<p class="empty">'+(result.message||'اطلاعات موجودی هنوز دریافت نشده است.')+'</p>';return;}
  const rows=(result.items||[]).map(item=>{
    const low=Number(item.stock)<=Number(item.min);
    return '<tr><td>'+escapeHtml(item.name)+'</td><td>'+fmt(item.stock)+' '+escapeHtml(item.unit||'')+'</td><td>'+fmt(item.min)+' '+escapeHtml(item.unit||'')+'</td><td class="'+(low?'low':'ok')+'">'+(low?'نیاز به تأمین':'موجود')+'</td></tr>';
  }).join('');
  $('inventoryContent').innerHTML=rows?'<table class="inventory-table"><thead><tr><th>کالا</th><th>موجودی</th><th>حداقل</th><th>وضعیت</th></tr></thead><tbody>'+rows+'</tbody></table>':'<p class="empty">کالایی در انبار ثبت نشده است.</p>';
}
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));}
async function refreshDashboard(){
  if(!ownerSession)return;
  $('refreshButton').disabled=true;$('applyDates').disabled=true;setMessage('dashboardMessage','در حال دریافت اطلاعات...');
  try{
    await Promise.all([loadSummary(),loadInventory()]);
    $('lastUpdated').textContent='آخرین به‌روزرسانی: '+new Date().toLocaleString('fa-IR');
    setMessage('dashboardMessage','اطلاعات با موفقیت به‌روزرسانی شد.','success');
  }catch(error){setMessage('dashboardMessage',error.message,'error');}
  finally{$('refreshButton').disabled=false;$('applyDates').disabled=false;}
}
$('refreshButton').addEventListener('click',refreshDashboard);
$('applyDates').addEventListener('click',refreshDashboard);
$('logoutButton').addEventListener('click',showLogin);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: '/owner/' }).catch(() => {});
  });
}
