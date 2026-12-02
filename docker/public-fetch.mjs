// Resolve at connection time and reject non-public addresses, including DNS rebinding.
import {lookup as dnsLookup} from 'node:dns';
import {BlockList,isIP} from 'node:net';
import {request as httpsRequest} from 'node:https';
import {Readable} from 'node:stream';
import {createGunzip,createInflate,createBrotliDecompress} from 'node:zlib';
const deny=new BlockList(),global6=new BlockList();
for(const [address,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]])deny.addSubnet(address,bits,'ipv4');
global6.addSubnet('2000::',3,'ipv6');
for(const [address,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])deny.addSubnet(address,bits,'ipv6');
export function publicAddress(address){const v=isIP(address);return v===4?!deny.check(address,'ipv4'):v===6&&global6.check(address,'ipv6')&&!deny.check(address,'ipv6')}
function safeLookup(host,options,callback){
 dnsLookup(host,{all:true,family:options.family||0,verbatim:true},(error,records)=>{
  if(error)return callback(error);
  if(!records.length||records.some(x=>!publicAddress(x.address)))return callback(Error('non_public_destination'));
  if(options.all)return callback(null,records);
  callback(null,records[0].address,records[0].family);
 });
}
export async function publicFetch(input,init){
 const req=new Request(input,init);const u=new URL(req.url);
 if(u.protocol!=='https:'||u.username||u.password||u.port||isIP(u.hostname.replace(/^\[|\]$/g,''))||!u.hostname.includes('.'))throw Error('invalid_https_destination');
 if(req.redirect!=='manual'&&req.redirect!=='error')throw Error('redirect_follow_not_allowed');
 const body=req.body?Buffer.from(await req.arrayBuffer()):undefined;
 const headers=Object.fromEntries(req.headers);delete headers.host;headers['accept-encoding']='identity';if(body)headers['content-length']=String(body.length);
 return new Promise((resolve,reject)=>{
  const outgoing=httpsRequest(u,{method:req.method,headers,lookup:safeLookup,agent:false,signal:req.signal},res=>{
   const status=res.statusCode,head=new Headers();
   for(let i=0;i<res.rawHeaders.length;i+=2)head.append(res.rawHeaders[i],res.rawHeaders[i+1]);
   if(status>=300&&status<400&&req.redirect==='error'){res.destroy();reject(Error('redirect_rejected'));return}
   if(req.method==='HEAD'||[204,205,304].includes(status)){res.resume();resolve(new Response(null,{status,headers:head}));return}
   let stream=res;const coding=head.get('content-encoding');
   const decoder=coding==='gzip'?createGunzip():coding==='deflate'?createInflate():coding==='br'?createBrotliDecompress():null;
   if(decoder){res.on('error',e=>decoder.destroy(e));stream=res.pipe(decoder);head.delete('content-encoding');head.delete('content-length')}
   try{resolve(new Response(Readable.toWeb(stream),{status,headers:head}))}catch(e){res.destroy();reject(e)}
  });
  outgoing.on('error',reject);outgoing.end(body);
 });
}
