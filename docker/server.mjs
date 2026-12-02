import './register.mjs';
import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {createRuntime} from './runtime.mjs';
import {publicFetch} from './public-fetch.mjs';

const secret=process.env.EVERIA_SECRET;
if(typeof secret!=='string'||secret.trim().length<32)throw Error('Set EVERIA_SECRET to a random secret of at least 32 characters');
const rawOrigin=process.env.EVERIA_PUBLIC_URL;
if(!rawOrigin)throw Error('Set EVERIA_PUBLIC_URL to the public HTTPS origin');
const u=new URL(rawOrigin);if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||!u.hostname.includes('.'))throw Error('EVERIA_PUBLIC_URL must be an HTTPS origin');
const origin=u.origin,port=Number(process.env.PORT||8787);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT');
globalThis.fetch=publicFetch;
const {default:worker,ChatTasks,PushDevice}=await import('../src/index.js');
const runtime=createRuntime({path:process.env.EVERIA_DB||'/data/everia.sqlite',secret,ChatTasks,PushDevice});
const MAX=630000;
const server=createServer({requestTimeout:20000,headersTimeout:10000},async(req,res)=>{
 try{
  if(!req.url?.startsWith('/')||req.url.startsWith('//')){res.writeHead(400);res.end();return}
  if(req.url==='/readyz'&&req.method==='GET'){res.writeHead(200,{'Cache-Control':'no-store'});res.end('ok');return}
  const headers=new Headers();for(const [k,v] of Object.entries(req.headers))if(v!==undefined&&k!=='host')headers.set(k,Array.isArray(v)?v.join(', '):v);
  let body,bytes=0;
  if(req.method==='POST'){
   const length=Number(req.headers['content-length']||0);if(length>MAX){res.writeHead(413,{'Connection':'close'});res.end();return}
   const chunks=[];for await(const part of req){bytes+=part.length;if(bytes>MAX){res.writeHead(413,{'Connection':'close'});res.end();return}chunks.push(part)}body=Buffer.concat(chunks);
  }
  const url=new URL(req.url,origin);if(url.origin!==origin){res.writeHead(400);res.end();return}
  const result=await worker.fetch(new Request(url,{method:req.method,headers,body}),runtime.env);
  res.writeHead(result.status,Object.fromEntries(result.headers));
  if(result.body)Readable.fromWeb(result.body).on('error',()=>res.destroy()).pipe(res);else res.end();
 }catch{if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({error:'server_error'}))}
});
server.on('error',()=>{console.error('listen_failed');process.exit(1)});
server.listen(port,'0.0.0.0',()=>{runtime.start();console.info('Everia self-hosted backend listening on '+port)});
let stopping=false;async function shutdown(){if(stopping)return;stopping=true;server.close();server.closeAllConnections();await runtime.stop();process.exit(0)}
process.on('SIGTERM',()=>void shutdown());process.on('SIGINT',()=>void shutdown());
