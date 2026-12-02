import { Receiver } from "@upstash/qstash";
import { ID,TASK_ID,settings,loadFresh,cas,seal,unseal,terminal } from "../lib/store.js";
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
  try{
    let claimed;
    for(let i=0;i<5;i++){
      const old=await loadFresh(cfg,device,role),s=old.state,j=s.job;
      if(s.revision!==revision||j?.id!==id)return json({ok:true,ignored:true});
      if(j.status==="running")return json({error:"already_running"},503);
      if(j.status!=="queued")return json({ok:true,ignored:true});
      const next={...s,job:{...j,status:"running",startedAt:Date.now()}};
      if(await cas(cfg,device,role,old,next)){claimed=next.job;break}
    }
    if(!claimed)return json({error:"storage_conflict"},503);
    let result,error;
    try{result=seal(cfg,await generate(unseal(cfg,claimed.request)))}catch(e){error=/^(model_[a-z0-9_]+|payload_too_large|empty_model_reply)$/.test(e.message)?e.message:"generation_failed"}
    for(let i=0;i<5;i++){
      const old=await loadFresh(cfg,device,role),s=old.state,j=s.job;
      if(s.revision!==revision||j?.id!==id||j.status!=="running"||j.startedAt!==claimed.startedAt)return json({ok:true,ignored:true});
      const next={...s,job:terminal(j,error?"failed":"done",error,result)};
      if(await cas(cfg,device,role,old,next))return json({ok:true});
    }
    return json({error:"storage_conflict"},503);
  }catch{return json({error:"backend_unavailable"},503)}
}};
