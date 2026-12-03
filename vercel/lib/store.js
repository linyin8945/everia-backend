import { createHash, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual, randomUUID } from "node:crypto";
const env=process.env, DAY=86400000;
export const ID=/^[a-zA-Z0-9_-]{1,128}$/;
export const TASK_ID=/^[a-zA-Z0-9_-]{8,128}$/;
export const digest=s=>createHash("sha256").update(s).digest("hex");
export function secretOk(auth){
  return typeof env.EVERIA_SECRET==="string"&&env.EVERIA_SECRET.trim().length>=32&&typeof auth==="string"&&auth.startsWith("Bearer ")&&auth.length<=4096&&timingSafeEqual(Buffer.from(digest(auth.slice(7))),Buffer.from(digest(env.EVERIA_SECRET)));
}
export function settings(){
  const secret=env.EVERIA_SECRET, redis=env.UPSTASH_REDIS_REST_URL||env.KV_REST_API_URL, redisToken=env.UPSTASH_REDIS_REST_TOKEN||env.KV_REST_API_TOKEN;
  const origin=env.EVERIA_PUBLIC_URL||(env.VERCEL_PROJECT_PRODUCTION_URL&&"https://"+env.VERCEL_PROJECT_PRODUCTION_URL);
  if(!secret||secret.trim().length<32||!redis||!redisToken||!origin||!env.QSTASH_TOKEN||!env.QSTASH_CURRENT_SIGNING_KEY||!env.QSTASH_NEXT_SIGNING_KEY)throw Error("backend_not_configured");
  const url=new URL(origin), r=new URL(redis), q=new URL(env.QSTASH_URL||"https://qstash.upstash.io");
  if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||url.pathname!=="/"||r.protocol!=="https:"||q.protocol!=="https:")throw Error("backend_not_configured");
  return {secret,redis:r.href.replace(/\/$/,""),redisToken,origin:url.origin,callback:url.origin+"/api/execute",qstash:q.href.replace(/\/$/,""),qstashToken:env.QSTASH_TOKEN,currentSigningKey:env.QSTASH_CURRENT_SIGNING_KEY,nextSigningKey:env.QSTASH_NEXT_SIGNING_KEY};
}
function keyBytes(cfg){return createHash("sha256").update("everia-vercel-v1:"+cfg.secret).digest()}
export function seal(cfg,data){
  const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",keyBytes(cfg),iv);
  const body=Buffer.concat([cipher.update(JSON.stringify(data),"utf8"),cipher.final()]);
  return [iv,cipher.getAuthTag(),body].map(x=>x.toString("base64url")).join(".");
}
export function unseal(cfg,value){
  const [iv,tag,body]=value.split(".").map(x=>Buffer.from(x,"base64url"));
  const decipher=createDecipheriv("aes-256-gcm",keyBytes(cfg),iv);decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(body),decipher.final()]).toString("utf8"));
}
export async function redis(cfg,...args){
  const response=await fetch(cfg.redis,{method:"POST",headers:{Authorization:"Bearer "+cfg.redisToken,"Content-Type":"application/json"},body:JSON.stringify(args),redirect:"error",signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error("storage_unavailable");
  const data=await response.json();if(data.error)throw Error("storage_unavailable");return data.result;
}
function keys(cfg,device,role){
  const base="everia:v1:"+digest(cfg.secret+":"+device+":"+role);
  return [base+":state",base+":revision"];
}
const CAS="local old=redis.call('GET',KEYS[1]) or ''; local rev=redis.call('GET',KEYS[2]) or '0'; if old~=ARGV[1] or rev~=ARGV[2] then return 0 end; redis.call('SET',KEYS[2],ARGV[3]); if ARGV[4]=='' then redis.call('DEL',KEYS[1]) else redis.call('SET',KEYS[1],ARGV[4],'EX',604800) end; return 1";
export async function load(cfg,device,role){
  const [raw,rev]=await redis(cfg,"MGET",...keys(cfg,device,role));
  return {raw:raw||"",rev:rev||"0",state:raw?JSON.parse(raw):{revision:Number(rev||0),job:null,schedule:null}};
}
export async function cas(cfg,device,role,old,next){
  const value=next.job||next.schedule||next.outbox?.length?JSON.stringify(next):"";
  return Number(await redis(cfg,"EVAL",CAS,2,...keys(cfg,device,role),old.raw,String(old.rev),String(next.revision),value))===1;
}
export function view(cfg,s){
  const j=s.job;
  return {revision:s.revision,outbox:(s.outbox||[]).map(o=>({...o,result:unseal(cfg,o.result)})),job:j?{id:j.id,kind:j.kind,status:j.status,createdAt:j.createdAt,finishedAt:j.finishedAt,pushAccepted:j.pushAccepted,pushPending:j.pushPending,error:j.error,result:j.result?unseal(cfg,j.result):undefined}:null,schedule:s.schedule?{mode:s.schedule.mode,intervalMs:s.schedule.intervalMs,nextAt:s.schedule.nextAt,expiresAt:s.schedule.expiresAt}:null};
}
export function terminal(j,status,error,result){
  return {id:j.id,kind:j.kind,status,createdAt:j.createdAt,finishedAt:Date.now(),...(error?{error}:{}),...(result?{result}:{})};
}
function scheduledExpired(s,now){return s.schedule&&s.schedule.expiresAt<=now}
export async function loadFresh(cfg,device,role){
  for(let i=0;i<4;i++){
    const old=await load(cfg,device,role),j=old.state.job,now=Date.now();
    if(!j){if(scheduledExpired(old.state,now)){if(await cas(cfg,device,role,old,{...old.state,schedule:null}))continue;continue}return old;}
    const stale=j.status==="running"&&now-j.startedAt>150000||j.status==="queued"&&now-j.createdAt>300000;
    const expired=j.finishedAt&&now-j.finishedAt>=7*DAY;
    if(!stale&&!expired)return old;
    const next=old.state.schedule?.presence&&stale?{...old.state,job:null,schedule:{...old.state.schedule,id:randomUUID(),previousId:j.id,dispatchPending:true,nextAt:now+120000}}:{...old.state,job:expired?null:terminal(j,"interrupted",j.status==="queued"?"dispatch_interrupted":"execution_interrupted"),schedule:null};
    if(await cas(cfg,device,role,old,next))continue;
  }
  throw Error("storage_conflict");
}
export async function publish(cfg,device,role,revision,id,at=0,mode="generate"){
  const body=JSON.stringify(mode==="generate"?{device,role,revision,id}:{device,role,revision,id,mode});
  const delay=Math.max(0,Math.ceil((at-Date.now())/1000));
  const response=await fetch(cfg.qstash+"/v2/publish/"+cfg.callback,{method:"POST",headers:{Authorization:"Bearer "+cfg.qstashToken,"Content-Type":"application/json","Upstash-Retries":"3","Upstash-Timeout":"120s","Upstash-Deduplication-Id":digest(cfg.callback+":"+body),...(delay?{"Upstash-Delay":Math.min(604800,delay)+"s"}:{})},body,redirect:"error",signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error("dispatch_unavailable");
}

// One shared generation budget for this secret; manual user requests are not counted.
const RESERVE="local n=tonumber(redis.call('GET',KEYS[1]) or '0'); if n>=tonumber(ARGV[1]) then return 0 end; redis.call('INCR',KEYS[1]); redis.call('EXPIRE',KEYS[1],172800); return 1";
export async function reservePresence(cfg){const day=new Date().toISOString().slice(0,10),key="everia:presence:budget:"+digest(cfg.secret)+":"+day;return Number(await redis(cfg,"EVAL",RESERVE,1,key,400))===1}
export async function dispatchSchedule(cfg,device,role,revision,schedule){
  await publish(cfg,device,role,revision,schedule.id,schedule.nextAt);
  for(let i=0;i<3;i++){
    const old=await load(cfg,device,role),s=old.state;
    if(s.revision!==revision||s.schedule?.id!==schedule.id||!s.schedule.dispatchPending||s.job)return;
    if(await cas(cfg,device,role,old,{...s,schedule:{...s.schedule,dispatchPending:false}}))return;
  }
}
