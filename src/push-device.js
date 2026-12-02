import {DurableObject} from "cloudflare:workers";
import {buildPushPayload} from "@block65/webcrypto-web-push";
const json=(body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const b64=v=>btoa(String.fromCharCode(...new Uint8Array(v))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const decode=s=>Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/")+"=".repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
const supported=h=>h==="fcm.googleapis.com"||h==="updates.push.services.mozilla.com"||h.endsWith(".push.apple.com")||h==="web.push.apple.com"||h.endsWith(".notify.windows.com");
function checkSub(s){try{const u=new URL(s.endpoint);return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&!u.hash&&supported(u.hostname)&&s.endpoint.length<2048&&decode(s.keys.p256dh).length===65&&decode(s.keys.auth).length===16}catch{return false}}
function prefs(p){return {preview:["full","name","hidden"].includes(p?.preview)?p.preview:"hidden",mode:p?.mode==="batch"?"batch":"single"}}
export class PushDevice extends DurableObject{
 constructor(ctx,env){super(ctx,env);this.ctx=ctx;this.store=ctx.storage}
 async keys(origin){let keys=await this.store.get("keys");if(keys)return keys;const pair=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);const pub=await crypto.subtle.exportKey("raw",pair.publicKey),priv=await crypto.subtle.exportKey("jwk",pair.privateKey);keys={publicKey:b64(pub),privateKey:priv.d,subject:origin};await this.store.put("keys",keys);return keys}
 async fetch(req){
  const op=new URL(req.url).pathname.slice(1);let p={};if(req.method==="POST"){try{const raw=await req.text();if(raw.length>40000)return json({error:"push_payload_too_large"},400);p=JSON.parse(raw)}catch{return json({error:"invalid_push_payload"},400)}}
  if(op==="key")return this.ctx.blockConcurrencyWhile(async()=>{const keys=await this.keys(req.headers.get("x-everia-origin"));return json({publicKey:keys.publicKey})});
  if(op==="subscribe"){if(!checkSub(p.subscription))return json({error:"invalid_push_subscription"},400);await this.store.put("subscription",{subscription:p.subscription,prefs:prefs(p.preferences)});return json({ok:true})}
  if(op==="preferences"){const sub=await this.store.get("subscription");if(!sub)return json({error:"push_not_subscribed"},409);await this.store.put("subscription",{...sub,prefs:prefs(p.preferences)});return json({ok:true})}
  if(op==="disable"){await this.store.delete("subscription");return json({ok:true})}
  if(op!=="send"&&op!=="test")return json({error:"not_found"},404);
  const id=op==="test"?crypto.randomUUID():p.id;if(typeof id!=="string"||!/^[a-zA-Z0-9_-]{1,128}$/.test(id))return json({error:"invalid_push_id"},400);
  const stored=await this.ctx.blockConcurrencyWhile(async()=>{const sub=await this.store.get("subscription"),keys=await this.store.get("keys");if(!sub||!keys)return null;const seen=await this.store.get("sent")||{};if(seen[id])return null;const now=Date.now();for(const k of Object.keys(seen))if(now-seen[k]>8*86400000)delete seen[k];seen[id]=now;await this.store.put("sent",seen);return {sub,keys}});
  if(!stored)return json({ok:false,reason:"not_subscribed_or_already_attempted"});
  const {sub,keys}=stored,name=op==="test"?"Everia":String(p.name||"CHAR").slice(0,60),conversationId=op==="test"?"":String(p.conversationId||"").slice(0,128),entries=op==="test"?["后台推送测试"]:Array.isArray(p.messages)?p.messages.filter(x=>typeof x==="string"&&x.trim()).slice(0,20):[];
  if(!entries.length)return json({ok:false,reason:"no_visible_messages"});
  const list=sub.prefs.mode==="batch"?[entries.join("\n")]:entries;
  const results=await Promise.all(list.map(async(text,i)=>{const title=sub.prefs.preview==="hidden"?"新消息":name,body=sub.prefs.preview==="hidden"?"你收到了一条通知。":sub.prefs.preview==="name"?"发来了一条新消息":Array.from(text).slice(0,280).join("");try{const payload=await buildPushPayload({data:JSON.stringify({title,body,conversationId,tag:"everia-backend-"+id+"-"+i}),options:{ttl:3600,urgency:"high"}},sub.subscription,keys);const res=await fetch(sub.subscription.endpoint,{...payload,redirect:"manual",signal:AbortSignal.timeout(15000)});await res.body?.cancel().catch(()=>{});return res.status}catch{return 0}}));
  if(results.some(x=>x===404||x===410)){const current=await this.store.get("subscription");if(current?.subscription.endpoint===sub.subscription.endpoint)await this.store.delete("subscription")}
  return json({ok:results.some(x=>x>=200&&x<300),accepted:results.filter(x=>x>=200&&x<300).length,total:results.length,statuses:results});
 }
}
