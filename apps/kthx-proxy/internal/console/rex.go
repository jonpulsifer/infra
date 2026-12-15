package console

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strings"
)

const (
	RexProtocol             = "rex.control.v1"
	defaultRexServiceSuffix = ".tailscale.svc.cluster.local"
	fleetRexPort            = 7298
)

var rexTargetIDPattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

type RexConfig struct {
	RexHost       string
	TallboyHost   string
	FleetHosts    []string
	OwnerLogins   []string
	ServiceSuffix string
	UpstreamFor   func(RexTarget) (*url.URL, string)
	TLSConfigFor  func(serverName string) *tls.Config
}

type RexTarget struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Host    string `json:"host"`
	Service string `json:"-"`
	Port    int    `json:"-"`
	TLS     bool   `json:"-"`
	WSPath  string `json:"wsPath"`
}

func ResolveRexTargets(cfg RexConfig) []RexTarget {
	rexHost := strings.ToLower(strings.TrimSpace(cfg.RexHost))
	if rexHost == "" {
		return nil
	}
	tailnet := strings.TrimPrefix(rexHost, "rex.")
	targets := []RexTarget{
		{
			ID:      "rex",
			Label:   "Rex",
			Host:    rexHost,
			Service: "rex",
			Port:    443,
			TLS:     true,
			WSPath:  "/api/mate/rex",
		},
	}
	tallboyHost := strings.ToLower(strings.TrimSpace(cfg.TallboyHost))
	if tallboyHost != "" {
		targets = append(targets, RexTarget{
			ID:      "tallboy",
			Label:   "Tallboy",
			Host:    tallboyHost,
			Service: "tallboy-rex",
			Port:    443,
			TLS:     true,
			WSPath:  "/api/mate/rex/tallboy",
		})
	}
	seen := map[string]struct{}{"rex": {}, "tallboy": {}}
	for _, raw := range cfg.FleetHosts {
		id := strings.ToLower(strings.TrimSpace(raw))
		if id == "" || !rexTargetIDPattern.MatchString(id) {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		targets = append(targets, RexTarget{
			ID:      id,
			Label:   id,
			Host:    id + "." + tailnet,
			Service: "rex-" + id,
			Port:    fleetRexPort,
			TLS:     false,
			WSPath:  "/api/mate/rex/" + id,
		})
	}
	return targets
}

func parseRexTargetID(requestPath string) (string, bool) {
	if requestPath == "/api/mate/rex" {
		return "rex", true
	}
	if strings.HasPrefix(requestPath, "/api/mate/rex/") {
		id := strings.TrimPrefix(requestPath, "/api/mate/rex/")
		if rexTargetIDPattern.MatchString(id) {
			return id, true
		}
	}
	return "", false
}

func (h *Handler) hasLocalRex() bool {
	return len(h.rexTargets) > 0
}

func (h *Handler) isRexOwner(login string) bool {
	if len(h.rexOwners) == 0 {
		return false
	}
	_, ok := h.rexOwners[strings.ToLower(strings.TrimSpace(login))]
	return ok
}

func (h *Handler) authorizeRex(resolved *caller) (int, string) {
	if resolved == nil || resolved.role != "admin" || !h.isRexOwner(resolved.login) {
		return http.StatusForbidden, "owner access required"
	}
	return 0, ""
}

func (h *Handler) handleRexTargets(w http.ResponseWriter, resolved *caller) {
	if status, msg := h.authorizeRex(resolved); msg != "" {
		writeJSONError(w, status, msg)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]any{"targets": h.rexList})
}

func (h *Handler) handleRexFallbackPage(w http.ResponseWriter, resolved *caller) {
	if status, msg := h.authorizeRex(resolved); msg != "" {
		writeJSONError(w, status, msg)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(rexFallbackHTML))
}

func (h *Handler) handleRexWS(w http.ResponseWriter, r *http.Request, resolved *caller, targetID string) {
	if r.URL.RawQuery != "" {
		writeJSONError(w, http.StatusBadRequest, "invalid terminal target")
		return
	}
	if r.Header.Get("X-Kthx-Rex") != "" {
		writeJSONError(w, http.StatusForbidden, "invalid terminal origin")
		return
	}
	if status, msg := h.authorizeRex(resolved); msg != "" {
		writeJSONError(w, status, msg)
		return
	}
	target, ok := h.rexTargets[targetID]
	if !ok {
		writeJSONError(w, http.StatusForbidden, "owner access required")
		return
	}
	if r.Method != http.MethodGet ||
		!strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
		strings.TrimSpace(r.Header.Get("Sec-WebSocket-Protocol")) != RexProtocol {
		writeJSONError(w, http.StatusUpgradeRequired, "a terminal needs a WebSocket upgrade")
		return
	}

	upstreamURL, hostHeader := h.rexUpstream(target)
	transport := &http.Transport{DisableKeepAlives: true}
	if upstreamURL.Scheme == "https" {
		var tlsCfg *tls.Config
		if h.cfg.Rex.TLSConfigFor != nil {
			tlsCfg = h.cfg.Rex.TLSConfigFor(target.Host)
		} else {
			tlsCfg = &tls.Config{
				ServerName: target.Host,
				MinVersion: tls.VersionTLS12,
			}
		}
		transport.TLSClientConfig = tlsCfg
		transport.TLSNextProto = make(map[string]func(string, *tls.Conn) http.RoundTripper)
	}

	proxy := &httputil.ReverseProxy{
		FlushInterval: -1,
		Transport:     transport,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(upstreamURL)
			pr.Out.URL.Path = upstreamURL.Path
			pr.Out.URL.RawPath = upstreamURL.RawPath
			pr.Out.URL.RawQuery = upstreamURL.RawQuery
			pr.Out.Host = hostHeader
			pr.Out.Header.Del("Cookie")
			pr.Out.Header.Del("Origin")
			pr.Out.Header.Del("Tailscale-User-Login")
			for _, key := range strippedInboundHeaders {
				pr.Out.Header.Del(key)
			}
			pr.Out.Header.Set("Sec-WebSocket-Protocol", RexProtocol)
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			h.logger.Warn("rex upstream proxy error", "target", target.ID, "error", err)
			writeJSONError(w, http.StatusBadGateway, "rex upstream unavailable")
		},
	}
	proxy.ServeHTTP(w, r)
}

func (h *Handler) rexUpstream(target RexTarget) (*url.URL, string) {
	if h.cfg.Rex.UpstreamFor != nil {
		return h.cfg.Rex.UpstreamFor(target)
	}
	suffix := strings.TrimSpace(h.cfg.Rex.ServiceSuffix)
	if suffix == "" {
		suffix = defaultRexServiceSuffix
	}
	if target.TLS {
		return &url.URL{
			Scheme: "https",
			Host:   target.Service + suffix,
			Path:   "/api/control",
		}, target.Host
	}
	return &url.URL{
		Scheme: "http",
		Host:   fmt.Sprintf("%s%s:%d", target.Service, suffix, target.Port),
		Path:   "/api/control",
	}, fmt.Sprintf("%s:%d", target.Host, target.Port)
}

const rexFallbackHTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rex Local Terminal</title>
<style>
:root{color-scheme:dark;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
body{margin:0;background:#0d1117;color:#e6edf3;display:flex;flex-direction:column;height:100vh}
header{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid #30363d;background:#161b22}
select,input,button{background:#0d1117;color:#e6edf3;border:1px solid #30363d;border-radius:6px;padding:6px 10px;font:inherit;font-size:13px}
button{cursor:pointer;background:#21262d}
button:hover{border-color:#8b949e}
#status{font-size:12px;color:#8b949e;margin-left:auto}
main{flex:1;display:flex;flex-direction:column;min-height:0;padding:10px 14px;gap:8px}
#screen{flex:1;margin:0;padding:12px;background:#010409;border:1px solid #30363d;border-radius:8px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.35}
form{display:flex;gap:8px}
#cmd{flex:1}
</style>
</head>
<body>
<header>
<strong>Rex Local</strong>
<select id="target"></select>
<select id="session"></select>
<select id="block"></select>
<button id="refresh" type="button">Refresh</button>
<button id="newSession" type="button">New Shell</button>
<span id="status">Loading targets…</span>
</header>
<main>
<pre id="screen" tabindex="0"></pre>
<form id="inputForm">
<input id="cmd" type="text" autocomplete="off" spellcheck="false" placeholder="Line to send (Enter sends with CR)">
<button type="submit">Send</button>
<button id="ctrlC" type="button">Ctrl+C</button>
</form>
</main>
<script>
const targetEl=document.getElementById('target');
const sessionEl=document.getElementById('session');
const blockEl=document.getElementById('block');
const screenEl=document.getElementById('screen');
const statusEl=document.getElementById('status');
const cmdEl=document.getElementById('cmd');
let ws=null,seq=0,pending=new Map(),activeSession='',activeBlock='',pollTimer=null;
function setStatus(s){statusEl.textContent=s}
function rpc(method,payload){
  return new Promise((resolve,reject)=>{
    if(!ws||ws.readyState!==1)return reject(new Error('disconnected'));
    const id=String(++seq);
    const t=setTimeout(()=>{pending.delete(id);reject(new Error('timeout'))},15000);
    pending.set(id,{resolve,reject,t});
    ws.send(JSON.stringify({type:'request',id,method,payload}));
  });
}
function closeSocket(){
  clearTimeout(pollTimer);
  if(ws){ws.onclose=null;ws.close();ws=null}
  for(const p of pending.values()){clearTimeout(p.t);p.reject(new Error('closed'))}
  pending.clear();
}
async function pollScreen(){
  clearTimeout(pollTimer);
  if(!ws||ws.readyState!==1||!activeSession||!activeBlock)return;
  try{
    const frame=await rpc('block.method',{session_id:activeSession,block_id:activeBlock,method:'format',args:{format:'vt',extra_cursor:false,extra_modes:false,max_bytes:128000}});
    let text=frame.content||'';
    if(frame.id){
      const blob=await rpc('block.method',{session_id:activeSession,block_id:activeBlock,method:'blob_read',args:{id:frame.id,offset:Math.max(0,(frame.total||0)-96000),max_bytes:128000}});
      const d=blob.data||'';
      text=d.slice(d.indexOf('\n')+1);
    }
    screenEl.textContent=text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'');
  }catch(e){}
  pollTimer=setTimeout(pollScreen,document.hidden?2000:250);
}
async function loadBlocks(sid){
  blockEl.innerHTML='';
  activeBlock='';
  if(!sid)return;
  if(activeSession&&activeSession!==sid){
    await rpc('session.detach',{session_id:activeSession}).catch(()=>{});
  }
  await rpc('session.attach',{session_id:sid});
  activeSession=sid;
  const res=await rpc('session.list_blocks',{session_id:sid});
  const blocks=(res.blocks||[]).filter(b=>b.creator_name==='com.superlogical.terminal');
  for(const b of blocks){
    const opt=document.createElement('option');
    opt.value=b.block_id;
    opt.textContent=(b.label||'shell')+' · '+b.block_id.slice(-8);
    blockEl.appendChild(opt);
  }
  if(blocks.length){activeBlock=blocks[0].block_id;blockEl.value=activeBlock;pollScreen()}
  else{screenEl.textContent='No terminal blocks in session.'}
}
async function loadSessions(){
  sessionEl.innerHTML='';
  blockEl.innerHTML='';
  activeSession='';
  activeBlock='';
  const res=await rpc('session.list');
  const sessions=res.sessions||[];
  for(const s of sessions){
    const opt=document.createElement('option');
    opt.value=s.session_id;
    opt.textContent=(s.label||'Session')+' · '+s.session_id.slice(-8);
    sessionEl.appendChild(opt);
  }
  if(sessions.length){await loadBlocks(sessions[0].session_id)}
  else{screenEl.textContent='No sessions yet. Click New Shell.'}
}
async function connectTarget(wsPath){
  closeSocket();
  setStatus('Connecting…');
  const scheme=location.protocol==='https:'?'wss':'ws';
  ws=new WebSocket(scheme+'://'+location.host+wsPath,'rex.control.v1');
  ws.onmessage=ev=>{
    let msg;try{msg=JSON.parse(ev.data)}catch{return}
    if(msg.type==='welcome'){
      setStatus('Connected ('+targetEl.selectedOptions[0].textContent+')');
      loadSessions().catch(e=>setStatus(e.message));
      return;
    }
    if(msg.type==='response'&&msg.id&&pending.has(msg.id)){
      const p=pending.get(msg.id);pending.delete(msg.id);clearTimeout(p.t);
      if(msg.error)p.reject(new Error('Rex error'));else p.resolve(msg.payload||{});
    }
  };
  ws.onopen=()=>ws.send(JSON.stringify({type:'hello',api_revision:31,client:{kind:'cli',platform:'web',name:'kthx-local',version:'1'}}));
  ws.onclose=()=>setStatus('Disconnected');
  ws.onerror=()=>setStatus('Connection error');
}
async function init(){
  const res=await fetch('/api/mate/rex-local/targets');
  if(!res.ok){setStatus('Unauthorized ('+res.status+')');return}
  const data=await res.json();
  for(const t of data.targets||[]){
    const opt=document.createElement('option');
    opt.value=t.wsPath;
    opt.textContent=t.label+' ('+t.host+')';
    targetEl.appendChild(opt);
  }
  if(targetEl.options.length){await connectTarget(targetEl.value)}
  else{setStatus('No Rex targets configured')}
}
targetEl.onchange=()=>connectTarget(targetEl.value);
sessionEl.onchange=()=>loadBlocks(sessionEl.value);
blockEl.onchange=()=>{activeBlock=blockEl.value;pollScreen()};
document.getElementById('refresh').onclick=()=>loadSessions();
document.getElementById('newSession').onclick=async()=>{
  const created=await rpc('session.create',{initial_windows:[{layout:{block:{flavor:'com.superlogical.terminal.shell',options:{}}}}]});
  await loadSessions();
  sessionEl.value=created.session_id;
  await loadBlocks(created.session_id);
};
document.getElementById('inputForm').onsubmit=async ev=>{
  ev.preventDefault();
  if(!activeBlock)return;
  const line=cmdEl.value;
  cmdEl.value='';
  await rpc('block.method',{session_id:activeSession,block_id:activeBlock,method:'write',args:{data:line+'\r'}});
  pollScreen();
};
document.getElementById('ctrlC').onclick=async()=>{
  if(!activeBlock)return;
  await rpc('block.method',{session_id:activeSession,block_id:activeBlock,method:'write',args:{data:'\x03'}});
  pollScreen();
};
init().catch(e=>setStatus(e.message));
</script>
</body>
</html>
`
