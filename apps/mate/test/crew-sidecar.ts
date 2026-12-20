import { PROTOCOL_VERSION } from '@repo/mate-hands/protocol';

export function identityScript(root = '') {
  return String.raw`
import { readFileSync, chmodSync } from 'node:fs';
import { createServer } from 'node:net';
import { Duplex } from 'node:stream';
import { createSecureContext, TLSSocket } from 'node:tls';
const root = ${JSON.stringify(root)};
const path = root + '/bridge/task.sock';
const fail = () => process.exit(1);
setTimeout(fail, 60000);
const secureContext = createSecureContext({
  cert: readFileSync(root+'/run/mate-hands/tls/tls.crt'),
  key: readFileSync(root+'/run/mate-hands/tls/tls.key'),
  minVersion: 'TLSv1.2',
});
const transport = Duplex.from({readable:process.stdin,writable:process.stdout});
transport.on('error',fail);
const tls = new TLSSocket(transport,{isServer:true,secureContext});
tls.on('error',fail).on('close',fail);
const send = msg => tls.write(JSON.stringify(msg)+'\n');
let task, pending, next = 1, started = false;
const server = createServer(socket => {
  if (task) return socket.destroy();
  task = socket;
  server.close();
  let count = 0;
  socket.on('error',fail).on('data',chunk => {
    if (++count > 4 || chunk.length !== 1 || pending) return fail();
    if (next > 2 || chunk[0] !== next) return socket.write('N');
    pending = String(next++);
    send({type:'host.request',method:'cred.request',req:pending,
      params:{kind:'github',repo:'example/synthetic'}});
  });
  socket.on('close',()=>process.exit(next === 3 && !pending ? 0 : 1));
});
server.on('error',fail);
let buf = '';
tls.on('data',chunk => {
  buf += chunk;
  if (buf.length > 4096) return fail();
  while (buf.includes('\n')) {
    const end = buf.indexOf('\n');
    const msg = JSON.parse(buf.slice(0,end));
    buf = buf.slice(end+1);
    if (!started && msg.method === 'hello' && Number.isSafeInteger(msg.id)) {
      started = true;
      server.listen(path,()=>{
        chmodSync(path,0o660);
        send({id:msg.id,result:{protocol:${PROTOCOL_VERSION},epoch:1,watchdogMs:90000,credSocket:path}});
      });
    } else if (started && msg.method === 'ping') send({id:msg.id,result:null});
    else if (pending && msg.type === 'host.response' && msg.req === pending) {
      pending = undefined;
      task.write(msg.result.ok === true ? 'Y' : 'N');
    } else fail();
  }
});`;
}

export function taskScript(root = '') {
  return `
import { connect } from 'node:net';
import { existsSync, statSync } from 'node:fs';
const root = ${JSON.stringify(root)};
const fail = () => process.exit(1);
setTimeout(fail,45000);
if (!root && (existsSync("/run/mate-hands/tls/tls.key") || statSync("/bridge/task.sock").uid === process.getuid())) fail();
const socket = connect(root+'/bridge/task.sock');
const ops = [255,1,1,2];
let replies = '';
const issue = () => socket.write(Buffer.from([ops.shift()]));
socket.on('error',fail).once('connect',issue).on('data',chunk=>{
  if (chunk.length !== 1 || ![78,89].includes(chunk[0])) fail();
  replies += chunk;
  process.stdout.write(chunk);
  if (replies.length === 3) {
    process.stdin.once("data",ack=>{
      if (ack.length !== 1 || ack[0] !== 33) fail();
      issue();
    });
  } else if (ops.length) issue();
  else socket.end();
}).on('close',()=>{
  if (replies.length !== 4) fail();
  process.exit(0);
});`;
}
