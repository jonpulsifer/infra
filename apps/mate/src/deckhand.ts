export function deckhandPairing(owner: string): Response {
  const nonce = crypto.randomUUID();
  return new Response(
    `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Link Crew to Deckhand</title>
<style nonce="${nonce}">
body{margin:32px;max-width:440px;background:#15141e;color:#f5f3ff;font:16px/1.5 system-ui}p{color:#c1bcd2}button{background:#c3ff69;color:#11200b;font:600 15px system-ui;padding:12px 20px;border:0;border-radius:10px;cursor:pointer}
</style>
<h2>Link Crew to Deckhand</h2>
<p>Share your visible web session titles, IDs, activity and call status with <strong>deckhand.lolwtf.dev</strong> while this window stays open. No messages, credentials or controls.</p>
<button>Share status</button><p role="status"></p>
<script nonce="${nonce}">
const button=document.querySelector('button');
const statusLine=document.querySelector('[role=status]');
if (!opener) {button.disabled=true;statusLine.textContent='Start from Link Crew in Deckhand.';}
button.onclick=()=>{
  const {port1,port2}=new MessageChannel();
  opener.postMessage('deckhand-link-v1','https://deckhand.lolwtf.dev',[port2]);
  button.textContent='Stop sharing';
  let active=true;
  function stop(){active=false;port1.close();window.close();}
  button.onclick=stop;
  async function poll(){
    if(!active || !opener || opener.closed)return stop();
    try{
      const response=await fetch("/api/mate/deckhand?owner=${encodeURIComponent(owner)}",{cache:'no-store',signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw Error();
      const keys=await response.json();
      if(!active)return;
      port1.postMessage(keys);
      statusLine.textContent='Sharing '+keys.length+' sessions. Leave this window open.';
    }catch{
      port1.postMessage([]);
      statusLine.textContent='Crew unavailable. Check your console sign-in.';
    }
    if(active)setTimeout(poll,5000);
  }
  poll();
};
</script></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'`,
        'Referrer-Policy': 'no-referrer',
      },
    },
  );
}
