import webpush from "web-push";
import {lookup} from "node:dns/promises";
import ipaddr from "ipaddr.js";
import {redis,digest,seal,unseal,ID} from "./store.js";
import {json} from "./http.js";
import {randomUUID} from "node:crypto";
const base=(cfg,device)=>"everia:push:"+digest(cfg.secret+":"+device);
const read=async(cfg,key)=>{const raw=await redis(cfg,"GET",key);return raw?{raw,value:unseal(cfg,raw)}:null};
async function keys(cfg,device){
 const k=base(cfg,device)+":keys";let old=await read(cfg,k);if(old)return old.value;
 await redis(cfg,"SET",k,seal(cfg,webpush.generateVAPIDKeys()),"NX");old=await read(cfg,k);if(!old)throw Error("storage_unavailable");return old.value;
}
const supported=h=>h==="fcm.googleapis.com"||h==="updates.push.services.mozilla.com"||h.endsWith(".push.apple.com")||h==="web.push.apple.com"||h.endsWith(".notify.windows.com");
function checkSub(s){try{const u=new URL(s.endpoint);return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&!u.hash&&supported(u.hostname)&&s.endpoint.length<2048&&Buffer.from(s.keys.p256dh,"base64url").length===65&&Buffer.from(s.keys.auth,"base64url").length===16}catch{return false}}
const prefs=p=>({preview:["full","name","hidden"].includes(p?.preview)?p.preview:"hidden",mode:p?.mode==="batch"?"batch":"single"});
const REPLACE="if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end; if ARGV[2]=='' then redis.call('DEL',KEYS[1]) else redis.call('SET',KEYS[1],ARGV[2]) end; return 1";
export const hasPush=async(cfg,device)=>Number(await redis(cfg,"EXISTS",base(cfg,device)+":sub"))===1;
export async function sendPush(cfg,device,p){
 const k=base(cfg,device)+":sub",stored=await read(cfg,k);if(!stored)return {ok:false,reason:"not_subscribed"};
 const sub=stored.value,entries=(p.messages||[]).filter(x=>typeof x==="string"&&x.trim()).slice(0,20);
 if(!entries.length||!checkSub(sub.subscription))return {ok:false,reason:"no_visible_messages"};
 const kp=await keys(cfg,device);
 const claim=await redis(cfg,"SET",base(cfg,device)+":sent:"+digest(p.id),"1","NX","EX",691200);
 if(claim!=="OK")return {ok:false,reason:"already_attempted"};
 // Recheck subscription after claim so a concurrent disable suppresses delivery.
 const latest=await read(cfg,k);if(!latest||latest.raw!==stored.raw)return {ok:false,reason:"subscription_changed"};
 const list=sub.prefs.mode==="batch"?[entries.join("\n")]:entries;
 const name=String(p.name||"CHAR").slice(0,60),conversationId=String(p.conversationId||"").slice(0,128);
 const results=await Promise.all(list.map(async(text,i)=>{
  const title=sub.prefs.preview==="hidden"?"新消息":name,body=sub.prefs.preview==="hidden"?"你收到了一条通知。":sub.prefs.preview==="name"?"发来了一条新消息":Array.from(text).slice(0,280).join("");
  try{
   const addresses=await lookup(new URL(sub.subscription.endpoint).hostname,{all:true});
   if(!addresses.length||addresses.some(a=>ipaddr.process(a.address).range()!=="unicast"))return 0;
   const res=await webpush.sendNotification(sub.subscription,JSON.stringify({title,body,conversationId,tag:"everia-backend-"+p.id+"-"+i}),{TTL:3600,urgency:"high",timeout:7000,vapidDetails:{subject:cfg.origin,publicKey:kp.publicKey,privateKey:kp.privateKey}});
   return res.statusCode;
  }catch(e){return e.statusCode||0}
 }));
 if(results.some(x=>x===404||x===410))await redis(cfg,"EVAL",REPLACE,1,k,stored.raw,"");
 return {ok:results.some(x=>x>=200&&x<300),accepted:results.filter(x=>x>=200&&x<300).length,total:results.length,statuses:results};
}
export async function pushRoute(cfg,device,op,p){
 if(!ID.test(device||""))return json({error:"invalid_device"},400);
 const k=base(cfg,device)+":sub";
 if(op==="key")return json({publicKey:(await keys(cfg,device)).publicKey});
 if(op==="subscribe"){if(!checkSub(p.subscription))return json({error:"invalid_push_subscription"},400);await keys(cfg,device);await redis(cfg,"SET",k,seal(cfg,{subscription:{endpoint:p.subscription.endpoint,keys:{p256dh:p.subscription.keys.p256dh,auth:p.subscription.keys.auth}},prefs:prefs(p.preferences)}));return json({ok:true})}
 if(op==="disable"){await redis(cfg,"DEL",k);return json({ok:true})}
 if(op==="preferences"){for(let i=0;i<4;i++){const old=await read(cfg,k);if(!old)return json({error:"push_not_subscribed"},409);if(Number(await redis(cfg,"EVAL",REPLACE,1,k,old.raw,seal(cfg,{...old.value,prefs:prefs(p.preferences)})))===1)return json({ok:true})}return json({error:"storage_conflict"},409)}
 if(op==="test")return json(await sendPush(cfg,device,{id:randomUUID(),name:"Everia",conversationId:"",messages:["后台推送测试"]}));
 return json({error:"not_found"},404);
}
