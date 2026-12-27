// No third-party resources. The link fragment never reaches a GET request.
// Mail scanners may prefetch the page. Only the button redeems the code.
export const mailPage=`<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Открыть семейное меню · Твои рецепты</title>
<style>
*{box-sizing:border-box}body{margin:0;padding:24px;color:#312735;background:#fbf8f6;font:17px/1.5 system-ui}
main{width:min(100%,440px);margin:10vh auto}h1{font-size:clamp(26px,7vw,34px);line-height:1.15}
button{border:none;border-radius:16px;background:#993855;padding:15px 20px;width:100%;font:inherit;font-weight:650;color:white;cursor:pointer}
button:disabled{opacity:.62}a{color:#8f2d4d;overflow-wrap:anywhere}small{display:block;margin:20px 0}
</style></head><body><main>
<strong>Твои рецепты</strong><h1>Доступ к семейному меню</h1>
<p id="status" role="status">Откройте меню в своём аккаунте. Повторно платить не нужно.</p>
<button type="button" disabled>Открыть меню</button>
<small>Нужна помощь? <a href="mailto:support@dishfinder.ru">support@dishfinder.ru</a></small>
</main><script>
(()=>{
  const code=location.hash.slice(1),button=document.querySelector('button'),status=document.querySelector('#status');
  history.replaceState(null,'','/family-menu/access');
  const inactive=()=>{status.textContent='Ссылка недоступна или уже использована. Если меню не открылось, напишите в поддержку.';button.hidden=true;};
  if(!/^[A-Za-z0-9_-]{24}$/.test(code)){inactive();return;}
  button.disabled=false;
  button.onclick=async()=>{
    if(button.disabled)return;
    button.disabled=true;status.textContent='Проверяем оплату…';
    try{
      const prefix='fw-checkout:',slot=prefix+'mail-key';
      let checkoutKey=sessionStorage.getItem(slot);
      if(!checkoutKey){
        checkoutKey=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
        sessionStorage.setItem(slot,checkoutKey);
      }
      const res=await fetch('/api/family-menu/mail-access',{method:'POST',credentials:'omit',cache:'no-store',
        redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(14000),
        headers:{'Content-Type':'application/json'},body:JSON.stringify({code,checkoutKey})});
      if([400,403,404,409,410].includes(res.status)){inactive();return;}
      if(!res.ok)throw Error();
      const {id}=await res.json();
      if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))throw Error();
      sessionStorage.setItem(prefix+id,checkoutKey);
      sessionStorage.setItem(prefix+'latest',id);
      sessionStorage.removeItem(prefix+'help:'+id);
      sessionStorage.removeItem(slot);
      location.replace('/family-menu/?return='+id);
    }catch{
      status.textContent='Не удалось проверить оплату. Повторите попытку или напишите в поддержку.';
      button.disabled=false;
    }
  };
})();
</script></body></html>`;
