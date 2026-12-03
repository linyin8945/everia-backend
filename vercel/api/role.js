import { checkRequest,readLimited } from "../lib/model.js";
import { ID,TASK_ID,settings,secretOk,redis,loadFresh,cas,view,seal,publish,dispatchSchedule } from "../lib/store.js";
import {makePresence,presenceNext} from "../lib/presence.js";
import { pushRoute } from "../lib/push.js";
import { json,preflight } from "../lib/http.js";
export default {async fetch(request){
  const url=new URL(request.url),m=url.pathname.match(/^\/v1\/roles\/([a-zA-Z0-9_-]{1,128})\/([a-zA-Z0-9_-]{1,128})\/(state|manual|schedule|cancel|ack)$/);
  const push=url.pathname.match(/^\/v1\/push\/([a-zA-Z0-9_-]{1,128})\/(key|subscribe|preferences|disable|test)$/);
  const pushOp=push?.[2]||(url.searchParams.get("op")==="push"?url.searchParams.get("action"):null);
  const op=pushOp?"push":m?.[3]||(url.pathname==="/health"?"health":url.pathname.startsWith("/v1/push/")?"unsupported":url.searchParams.get("op")),device=push?.[1]||m?.[1]||url.searchParams.get("device"),role=m?.[2]||url.searchParams.get("role");
  if(!["health","state","manual","schedule","cancel","ack","push","unsupported"].includes(op))return json({error:"not_found"},404);
  if(request.method==="OPTIONS")return preflight();
  if(typeof process.env.EVERIA_SECRET!=="string"||process.env.EVERIA_SECRET.trim().length<32)return json({error:"secret_not_configured"},503);
  if(!secretOk(request.headers.get("authorization")))return json({error:"unauthorized"},401);
  if(op==="unsupported")return json({error:"unsupported_capability"},501);
  if(request.method!==(op==="health"||op==="state"||op==="push"&&pushOp==="key"?"GET":"POST"))return json({error:"method_not_allowed"},405);
  try{
    const cfg=settings();
    if(op==="push"){let p={};if(request.method==="POST"){try{p=await readLimited(request,40000)}catch{return json({error:"invalid_push_payload"},400)}}return await pushRoute(cfg,device,pushOp,p);}
    if(op==="health"){
      if(await redis(cfg,"PING")!=="PONG")throw Error("storage_unavailable");
      return json({service:"everia-backend",version:1,build:"0.5.0-alpha.1-vercel",ok:true,capabilities:["durable-chat-v1","unified-reply-v1","proactive-v1","web-push-v1","presence-v2"]});
    }
    if(!ID.test(device||"")||!ID.test(role||""))return json({error:"invalid_role"},400);
    let p={};if(request.method==="POST"){try{p=await readLimited(request,630000)}catch{return json({error:"invalid_payload"},400)}}
    if(op!=="state"&&(!p||!Number.isSafeInteger(p.revision)||p.revision<1))return json({error:"invalid_revision"},400);
    let model;
    if(op==="manual"||op==="schedule"){try{if(!TASK_ID.test(p.id||""))throw Error("invalid_task_id");model=checkRequest(p.request)}catch{return json({error:"invalid_model_request"},400)}}
    const now=Date.now();
    if(op==="schedule"&&(!["auto","interval"].includes(p.mode)||!Number.isFinite(p.expiresAt)||p.expiresAt<=now||p.expiresAt>now+7*86400000))return json({error:"invalid_schedule_lease"},400);
    for(let attempt=0;attempt<5;attempt++){
      const old=await loadFresh(cfg,device,role),s=old.state,j=s.job;
      if(op==="state"){if(!j&&s.schedule?.dispatchPending)await dispatchSchedule(cfg,device,role,s.revision,s.schedule);for(const o of (s.outbox||[]).filter(x=>x.pushPending&&now-x.finishedAt<120000).slice(0,3))await publish(cfg,device,role,s.revision,o.id,0,"push").catch(()=>{});return json(view(cfg,s));}
      if(op==="manual"&&j?.id===p.id&&p.revision===s.revision){
        if(j.status==="queued")await publish(cfg,device,role,s.revision,j.id);
        return json(view(cfg,s),202);
      }
      if(op==="schedule"&&s.schedule?.id===p.id&&s.revision===p.revision&&!j){await dispatchSchedule(cfg,device,role,s.revision,s.schedule);return json(view(cfg,s),202)}
      let next;
      if(op==="cancel"){
        if(p.revision<=s.revision)return json({error:"stale_revision",revision:s.revision},409);
        if(s.outbox?.length)return json({error:"outbox_pending",revision:s.revision},409);next={revision:p.revision,job:null,schedule:null};
      }else if(op==="ack"){
        if(p.revision===s.revision&&s.outbox?.some(o=>o.id===p.id)){next={...s,outbox:s.outbox.filter(o=>o.id!==p.id)};}else{if(p.revision!==s.revision||j?.id!==p.id||!["done","failed","interrupted"].includes(j?.status))return json({error:"ack_conflict",revision:s.revision},409);
        next={...s,job:null,schedule:null};}
      }else{
        if(p.revision<=s.revision||j||s.outbox?.length)return json({error:"role_busy_or_stale",revision:s.revision},409);
        const meta={roleName:typeof p.roleName==="string"?p.roleName.slice(0,60):"CHAR",unified:p.unified===true};
        if(op==="schedule"){
          const intervalMs=Math.max(60000,Math.min(86400000,Math.round(Number(p.intervalMs)||1800000))),nextAt=Math.max(now+1000,Math.min(p.expiresAt,Number(p.nextAt)||now+intervalMs));
          const presence=makePresence(p.presence,nextAt,now);next={revision:p.revision,job:null,schedule:{id:p.id,dispatchPending:true,mode:p.mode,intervalMs,nextAt:presence?presenceNext(presence):nextAt,expiresAt:p.expiresAt,request:seal(cfg,model),...meta,...(presence?{presence}:{})}};
        }else next={revision:p.revision,job:{id:p.id,kind:"manual",status:"queued",createdAt:Date.now(),request:seal(cfg,model),...meta},schedule:null};
      }
      if(!await cas(cfg,device,role,old,next))continue;
      if(op==="schedule"){await dispatchSchedule(cfg,device,role,next.revision,next.schedule);return json(view(cfg,next),202)}
      if(op==="manual"){await publish(cfg,device,role,next.revision,p.id);return json(view(cfg,next),202)}
      return json(view(cfg,next));
    }
    return json({error:"storage_conflict"},409);
  }catch(e){
    const code=["backend_not_configured","storage_unavailable","storage_conflict","dispatch_unavailable"].includes(e.message)?e.message:"backend_unavailable";
    return json({error:code},503);
  }
}};
