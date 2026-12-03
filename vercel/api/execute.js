import { Receiver } from "@upstash/qstash";
import { ID,TASK_ID,settings,loadFresh,cas,seal,unseal,terminal,publish,dispatchSchedule,reservePresence } from "../lib/store.js";
import {finishPresence,presenceDue} from "../lib/presence.js";
import { randomUUID } from "node:crypto";
import { promptForSchedule,parsePlan,notificationEntries } from "../lib/plan.js";
import { sendPush,hasPush } from "../lib/push.js";
import { generate } from "../lib/model.js";
import { json } from "../lib/http.js";
export default {async fetch(request){
  if(request.method!=="POST")return json({error:"method_not_allowed"},405);
  let cfg;try{cfg=settings()}catch{return json({error:"backend_not_configured"},503)}
  const signature=request.headers.get("upstash-signature");
  if(!signature)return json({error:"unauthorized"},401);
  let body,p;
  try{
    const reader=request.body.getReader(),chunks=[];let n=0;
    while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>4096){await reader.cancel();return json({error:"invalid_payload"},400)}chunks.push(value)}
    body=Buffer.concat(chunks).toString("utf8");
    const receiver=new Receiver({currentSigningKey:cfg.currentSigningKey,nextSigningKey:cfg.nextSigningKey});
    if(!await receiver.verify({signature,body,url:cfg.callback}))return json({error:"unauthorized"},401);
    p=JSON.parse(body);
  }catch{return json({error:"unauthorized"},401)}
  if(!p||!ID.test(p.device||"")||!ID.test(p.role||"")||!TASK_ID.test(p.id||"")||!Number.isSafeInteger(p.revision)||p.revision<1)return json({error:"invalid_payload"},400);
  const {device,role,id,revision}=p;
  if(p.mode!==undefined&&p.mode!=="push")return json({error:"invalid_payload"},400);
  try{
    if(p.mode==="push"){
      const old=await loadFresh(cfg,device,role),s=old.state,j=s.outbox?.find(o=>o.id===id)||s.job;
      const inOutbox=!!s.outbox?.some(o=>o.id===id);const patch=(state,entry)=>inOutbox?{...state,outbox:state.outbox.map(o=>o.id===id?entry:o)}:{...state,job:entry};
      if(s.revision!==revision||j?.id!==id||j.status!=="done"||!j.pushPending)return json({ok:true,ignored:true});
      if(j.pushStartedAt&&Date.now()-j.pushStartedAt<25000)return json({error:"push_running"},503);
      if(!await cas(cfg,device,role,old,patch(s,{...j,pushStartedAt:Date.now()})))return json({error:"storage_conflict"},503);
      let accepted=false;
      try{const result=unseal(cfg,j.result);accepted=(await sendPush(cfg,device,{id,conversationId:role,name:j.roleName,messages:notificationEntries(result)})).ok===true}catch{}
      for(let i=0;i<5;i++){const curr=await loadFresh(cfg,device,role),state=curr.state;const entry=inOutbox?state.outbox?.find(o=>o.id===id):state.job;if(state.revision!==revision||entry?.id!==id||!entry.pushPending)return json({ok:true,ignored:true});if(await cas(cfg,device,role,curr,patch(state,{...entry,pushPending:false,pushAccepted:accepted})))return json({ok:true})}
      return json({error:"storage_conflict"},503);
    }
    let claimed,model;
    for(let i=0;i<5;i++){
      const old=await loadFresh(cfg,device,role),s=old.state;let j=s.job;
      if(s.revision!==revision)return json({ok:true,ignored:true});
      if(j?.id===id&&j.status==="done"&&j.pushPending){await publish(cfg,device,role,revision,id,0,"push");return json({ok:true})}
      if(s.outbox?.some(o=>o.id===id&&o.pushPending))await publish(cfg,device,role,revision,id,0,"push");if(!j&&s.schedule?.previousId===id){await dispatchSchedule(cfg,device,role,revision,s.schedule);return json({ok:true})}
      if(!j&&s.schedule?.id===id){
        if(s.schedule.expiresAt<=Date.now())return json({ok:true,ignored:true});
        if(s.schedule.nextAt>Date.now()+1500)return json({error:"not_due"},503);if(s.schedule.presence&&(s.outbox?.length||0)>=24){const next={...s,schedule:{...s.schedule,id:randomUUID(),previousId:id,dispatchPending:true,nextAt:Date.now()+3600000}};if(!await cas(cfg,device,role,old,next))continue;await dispatchSchedule(cfg,device,role,revision,next.schedule);return json({ok:true,paused:"outbox_full"})}
        j={id,kind:"proactive",status:"queued",createdAt:Date.now(),roleName:s.schedule.roleName,unified:s.schedule.unified,presence:!!s.schedule.presence};
        model=promptForSchedule(unseal(cfg,s.schedule.request),s.schedule,Date.now());
      }else{
        if(j?.id!==id)return json({ok:true,ignored:true});
        if(j.status==="running")return json({error:"already_running"},503);
        if(j.status!=="queued")return json({ok:true,ignored:true});
        model=unseal(cfg,j.request);
      }
      const next={...s,job:{...j,status:"running",startedAt:Date.now()}};
      if(await cas(cfg,device,role,old,next)){claimed=next.job;break}
    }
    if(!claimed)return json({error:"storage_conflict"},503);
    let result,error;
    try{
      if(claimed.presence&&!await reservePresence(cfg))throw Error('presence_budget_exhausted');result=await generate(model);
      if(claimed.kind==="proactive")result={provider:result.provider,parsed:parsePlan(result.provider,result.raw,claimed.unified)};
    }catch(e){error=/^(model_[a-z0-9_]+|payload_too_large|empty_model_reply|invalid_proactive_reply|presence_budget_exhausted)$/.test(e.message)?e.message:"generation_failed"}
    for(let i=0;i<5;i++){
      const old=await loadFresh(cfg,device,role),s=old.state,j=s.job,now=Date.now();
      if(s.revision!==revision||j?.id!==id||j.status!=="running"||j.startedAt!==claimed.startedAt)return json({ok:true,ignored:true});
      let next={revision,job:null,schedule:null,...(s.outbox?.length?{outbox:s.outbox}:{})};
      if(claimed.kind==="proactive"&&s.schedule?.presence){const outcome=finishPresence(s.schedule,result?.parsed,now,error,claimed.startedAt);if(error==='presence_budget_exhausted')outcome.nextAt=Math.max(outcome.nextAt,now+3600000);next.schedule=outcome.nextAt<s.schedule.expiresAt?{...s.schedule,presence:outcome.presence,id:randomUUID(),previousId:id,dispatchPending:true,nextAt:outcome.nextAt}:null;if(outcome.visible){const payload={provider:result.provider,parsed:outcome.parsed},entry=terminal(j,"done",undefined,seal(cfg,payload));entry.roleName=claimed.roleName;entry.pushPending=notificationEntries(payload).length>0&&await hasPush(cfg,device).catch(()=>false);next.outbox=[...(s.outbox||[]),entry]}}
      else if(error)next.job=terminal(j,"failed",error);
      else if(claimed.kind==="proactive"&&s.schedule){
        const plan=result.parsed,visible=plan.actions?.length>0||plan.messages.some(m=>typeof m==="string"?!!m.trim():typeof m?.text==="string"&&!!m.text.trim());
        if(visible){delete plan.nextCheckAt;next.job=terminal(j,"done",undefined,seal(cfg,result))}
        else if(!(s.schedule.mode==="auto"&&plan.nextCheckAt===null)){
          const proposed=Date.parse(plan.nextContactAt??plan.nextCheckAt),delay=s.schedule.mode==="interval"?s.schedule.intervalMs:Number.isFinite(proposed)?Math.max(60000,Math.min(86400000,proposed-now)):1800000;
          if(now+delay<s.schedule.expiresAt)next.schedule={...s.schedule,id:randomUUID(),previousId:id,dispatchPending:true,nextAt:now+delay};
        }
      }else next.job=terminal(j,"done",undefined,seal(cfg,result));
      if(next.job?.status==="done"&&claimed.unified&&notificationEntries(result).length&&await hasPush(cfg,device).catch(()=>false)){next.job.roleName=claimed.roleName;next.job.pushPending=true}
      if(!await cas(cfg,device,role,old,next))continue;
      if(next.schedule)await dispatchSchedule(cfg,device,role,revision,next.schedule);
      if(next.job?.pushPending||next.outbox?.some(o=>o.id===id&&o.pushPending))await publish(cfg,device,role,revision,id,0,"push");
      return json({ok:true});
    }
    return json({error:"storage_conflict"},503);
  }catch{return json({error:"backend_unavailable"},503)}
}};
