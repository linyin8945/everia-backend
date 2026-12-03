// Authenticated durable background generation.
import { DurableObject } from "cloudflare:workers";
import {makePresence,presenceNext,presencePrompt,finishPresence} from "./presence.js";
const MIN=60000, DAY=86400000, MAX_INPUT=600000, MAX_OUTPUT=300000;
const json=(body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const blank=()=>({revision:0,job:null,schedule:null});
const stateView=s=>({revision:s.revision,outbox:s.outbox||[],job:s.job?{id:s.job.id,kind:s.job.kind,status:s.job.status,createdAt:s.job.createdAt,finishedAt:s.job.finishedAt,pushAccepted:s.job.pushAccepted,pushPending:s.job.pushPending,error:s.job.error,result:s.job.result}:null,schedule:s.schedule?{mode:s.schedule.mode,intervalMs:s.schedule.intervalMs,nextAt:s.schedule.nextAt,expiresAt:s.schedule.expiresAt}:null});
function validId(s){return typeof s==="string"&&/^[a-zA-Z0-9_-]{8,128}$/.test(s)}
function checkRequest(p){
 if(!p||!["gemini","openai","anthropic"].includes(p.provider)||typeof p.url!=="string"||!p.body||typeof p.body!=="object"||Array.isArray(p.body))throw Error("invalid_model_request");
 const u=new URL(p.url);if(u.protocol!=="https:"||u.username||u.password||u.hash||u.port||!u.hostname.includes(".")||/^\d+(\.\d+)*$/.test(u.hostname)||/\.(local|internal|localhost)$/.test(u.hostname))throw Error("invalid_model_url");
 const headers={"Content-Type":"application/json","Accept":"application/json"};
 const allowed={"authorization":"Authorization","x-api-key":"x-api-key","x-goog-api-key":"x-goog-api-key","anthropic-version":"anthropic-version"};
 for(const [k,v] of Object.entries(p.headers||{})){const name=allowed[k.toLowerCase()];if(name&&typeof v==="string"&&v.length<=4096&&!/[\r\n]/.test(v))headers[name]=v}
 if(p.provider==="gemini"){if(!/\/models\/[^/]+:generateContent$/.test(u.pathname)||!headers["x-goog-api-key"]||!Array.isArray(p.body.contents)||!p.body.systemInstruction?.parts?.length)throw Error("invalid_gemini_request")}
 if(p.provider==="openai"&&(!u.pathname.endsWith("/chat/completions")||!headers.Authorization||!Array.isArray(p.body.messages)||!p.body.messages.some(m=>m.role==="system"&&typeof m.content==="string")))throw Error("invalid_openai_request");
 if(p.provider==="anthropic"&&(!u.pathname.endsWith("/messages")||!headers["x-api-key"]||!Array.isArray(p.body.messages)||typeof p.body.system!=="string"))throw Error("invalid_anthropic_request");
 if(u.search)throw Error("unsupported_model_url_query");
 const body=structuredClone(p.body);if(p.provider!=="gemini"){body.stream=false;delete body.stream_options}
 const result={provider:p.provider,url:u.href,headers,body};if(JSON.stringify(result).length>MAX_INPUT)throw Error("model_request_too_large");return result;
}
function active(s){return s.job&&["queued","running","done","failed","interrupted"].includes(s.job.status)}
function promptForSchedule(p,s,now){
 const q=structuredClone(p);
 const extra=(s.presence?presencePrompt(s.presence,now):"\n【后台自主联系】当前真实时间："+new Date(now).toISOString()+"。这不是 USER 新消息。自主判断是否联系，messages 可以为空；"+(s.unified?"保留原有互动协议，actions 由小手机同步时按权限执行，不声称本机业务已经执行。":"actions 必须为空，不执行任何本机业务，不声称已执行。")+"原有人设、关系、上下文与回复协议继续有效。"+(s.mode==="auto"?" 在同一 JSON 根对象附 nextCheckAt（未来 ISO 时间或 null，null 表示等待新上下文）；不为固定频率强制发送。优先识别近期双方真实达成的联系约定：若已到约定时间且仍然适用，自然履行约定；未到时间则按真实时间安排下一次检查，不要随意将一分钟等短期约定延后。区分角色已答应的约定与 USER 单方面提出但未获同意的要求。没有新消息不代表约定取消。":"")+"\n此前安排仅供参考："+(s.note||"无"));
 if(q.provider==="gemini")q.body.systemInstruction.parts.push({text:extra});
 else if(q.provider==="anthropic")q.body.system+=extra;
 else q.body.messages.find(m=>m.role==="system"&&typeof m.content==="string").content+=extra;
 return q;
}
function textOf(p,raw){
 if(p==="gemini")return raw.candidates?.[0]?.content?.parts?.filter(x=>!x.thought).map(x=>x.text||"").join("")||"";
 if(p==="anthropic")return raw.content?.filter(x=>x.type==="text").map(x=>x.text).join("")||"";
 return raw.choices?.[0]?.message?.content||"";
}
function parsePlan(p,raw,unified=false){
 let str=textOf(p,raw);if(typeof str!=="string"||!str.trim())throw Error("empty_model_reply");
 str=str.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,"");
 let data;try{data=JSON.parse(str)}catch{throw Error("invalid_proactive_reply")}if(!data||!Array.isArray(data.messages))throw Error("invalid_proactive_reply");
 return {...data,actions:unified&&Array.isArray(data.actions)?data.actions:[]};
}
async function readLimited(response,max,modelResponse=false){
 if(!response.body)throw Error("empty_response");const reader=response.body.getReader(),decoder=new TextDecoder();let size=0,body="";
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw Error("payload_too_large")}body+=decoder.decode(value,{stream:true})}body+=decoder.decode();try{return JSON.parse(body)}catch(e){if(modelResponse){if(/^\s*(?:<!doctype html|<html)/i.test(body))throw Error("model_html_response");if(/^\s*(?:data:|event:)/.test(body))throw Error("model_unexpected_stream");throw Error("model_invalid_json")}throw e}}finally{reader.releaseLock()}
}
function notificationEntries(result){
 const data=result.parsed||(()=>{try{return JSON.parse(textOf(result.provider,result.raw).trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,""))}catch{return null}})();
 const entries=(Array.isArray(data?.messages)?data.messages:[]).filter(m=>typeof m==="string"||m&&!m.narration&&!["narration","heart","reasoning","analysis","thinking","event"].includes(m.kind)).map(m=>typeof m==="string"?m:m?.kind==="photo"?"[照片]":m?.kind==="voice"?"[语音]":m?.text).filter(x=>typeof x==="string"&&x.trim()&&!/^\s*(?:[\[【](?:角色此刻的动作与环境|线上动描|动作描写|心声|思维过程|思考过程)[\]】]|<(?:think|thinking|analysis)\b)/i.test(x)).slice(0,20);
 if(!entries.length&&Array.isArray(data?.actions)&&data.actions.length)entries.push("有一条新的互动消息");
 return entries;
}
export class ChatTasks extends DurableObject {
 constructor(ctx,env){super(ctx,env);this.ctx=ctx;this.env=env;this.store=ctx.storage;this.abort=null}
 async load(){return await this.store.get("state")||blank()}
 async save(s){
  const now=Date.now();
  const pushAt=(s.outbox||[]).filter(o=>o.pushPending).reduce((a,o)=>Math.min(a,o.pushStartedAt?o.pushStartedAt+45000:now+100),Infinity);const next=s.job?.status==="queued"?now+100:s.job?.status==="running"?s.job.startedAt+150000:s.job?.finishedAt?s.job.finishedAt+7*DAY:Math.min(s.schedule?Math.max(now+100,Math.min(s.schedule.nextAt,s.schedule.expiresAt)):Infinity,pushAt);
  await this.store.transaction(async()=>{await this.store.put("state",s);if(Number.isFinite(next)&&next)await this.store.setAlarm(Math.max(now+100,next));else await this.store.deleteAlarm()});
 }
 async fetch(request){
  const op=new URL(request.url).pathname.slice(1);
  let p;try{p=request.method==="POST"?await readLimited(request,MAX_INPUT+30000):{}}catch{return json({error:"invalid_payload"},400)}
  return this.ctx.blockConcurrencyWhile(async()=>{
   const s=await this.load();
   if(op==="state")return json(stateView(s));
   if(!Number.isSafeInteger(p.revision)||p.revision<1)return json({error:"invalid_revision"},400);
   if(op==="manual"&&s.job?.id===p.id&&s.job.kind==="manual"&&p.revision===s.revision)return json(stateView(s));
   if(op==="cancel"){
    if(p.revision<=s.revision)return json({error:"stale_revision",revision:s.revision},409);
    if(s.outbox?.length)return json({error:"outbox_pending",revision:s.revision},409);this.abort?.abort();await this.save({revision:p.revision,job:null,schedule:null});return json(stateView({revision:p.revision,job:null,schedule:null}));
   }
   if(op==="ack"){
    if(p.revision===s.revision&&s.outbox?.some(o=>o.id===p.id)){s.outbox=s.outbox.filter(o=>o.id!==p.id);await this.save(s);return json(stateView(s))}if(p.revision!==s.revision||s.job?.id!==p.id||!["done","failed","interrupted"].includes(s.job?.status))return json({error:"ack_conflict",revision:s.revision},409);
    s.job=null;await this.save(s);return json(stateView(s));
   }
   if(p.revision<=s.revision||active(s)||s.outbox?.length)return json({error:"role_busy_or_stale",revision:s.revision},409);
   try{
    const model=checkRequest(p.request),now=Date.now(),meta={device:request.headers.get("x-everia-device"),role:request.headers.get("x-everia-role"),roleName:typeof p.roleName==="string"?p.roleName.slice(0,60):"CHAR",unified:p.unified===true};
    if(op==="manual"){
     if(!validId(p.id))throw Error("invalid_task_id");
     const n={revision:p.revision,job:{id:p.id,kind:"manual",status:"queued",createdAt:now,request:model,...meta},schedule:null};
     await this.save(n);return json(stateView(n),202);
    }
    if(op==="schedule"){
     if(!["auto","interval"].includes(p.mode)||!Number.isFinite(p.expiresAt)||p.expiresAt<=now||p.expiresAt>now+7*DAY)throw Error("invalid_schedule_lease");
     const intervalMs=Math.max(MIN,Math.min(DAY,Math.round(Number(p.intervalMs)||30*MIN)));
     const nextAt=Math.max(now+1000,Math.min(now+7*DAY,Number(p.nextAt)||now+intervalMs));
     const presence=makePresence(p.presence,nextAt,now);const n={revision:p.revision,job:null,schedule:{mode:p.mode,intervalMs,nextAt:presence?presenceNext(presence):nextAt,expiresAt:p.expiresAt,request:model,...meta,...(presence?{presence}:{})}};
     await this.save(n);return json(stateView(n),202);
    }
    return json({error:"not_found"},404)
   }catch(e){return json({error:e instanceof Error?e.message:"invalid_request"},400)}
  })
 }
 async alarm(){
  const claimed=await this.ctx.blockConcurrencyWhile(async()=>{
   const s=await this.load(),now=Date.now();
   if(s.job?.finishedAt){if(now>=s.job.finishedAt+7*DAY){s.job=null;s.schedule=null;await this.save(s)}else await this.save(s);return null}
   if(s.job?.status==="running"){
    if(s.schedule?.presence){const outcome=finishPresence(s.schedule,undefined,now,"execution_interrupted",s.job.startedAt);s.job=null;s.schedule={...s.schedule,presence:outcome.presence,nextAt:Math.max(now+120000,outcome.nextAt)};await this.save(s);return null}
    // An interrupted outbound call is never automatically retried.
    s.job={id:s.job.id,kind:s.job.kind,status:"interrupted",createdAt:s.job.createdAt,finishedAt:now,error:"execution_interrupted"};s.schedule=null;await this.save(s);return null;
   }
   if(!s.job){const entry=(s.outbox||[]).find(o=>o.pushPending&&(!o.pushStartedAt||now-o.pushStartedAt>=45000));if(entry){entry.pushStartedAt=now;await this.save(s);return {pushOnly:true,id:entry.id,revision:s.revision,device:entry.device,role:entry.role,roleName:entry.roleName,result:entry.result}}}
   if(!s.job&&s.schedule){
    if(s.schedule.expiresAt<=now){s.schedule=null;await this.save(s);return null}
    if(s.schedule.nextAt>now){await this.save(s);return null}
    if(s.schedule.presence){if((s.outbox?.length||0)>=24){s.schedule.nextAt=now+3600000;await this.save(s);return null}const day=new Date(now).toISOString().slice(0,10),oldBudget=await this.store.get("presenceBudget"),count=oldBudget?.day===day?oldBudget.count:0;if(count>=96){s.schedule.nextAt=now+3600000;await this.save(s);return null}await this.store.put("presenceBudget",{day,count:count+1})}
    s.job={id:crypto.randomUUID(),kind:"proactive",status:"queued",createdAt:now,device:s.schedule.device,role:s.schedule.role,roleName:s.schedule.roleName,unified:s.schedule.unified};
   }
   if(s.job?.status!=="queued")return null;
   s.job.status="running";s.job.startedAt=now;
   const model=s.job.kind==="manual"?s.job.request:promptForSchedule(s.schedule.request,s.schedule,now);
   await this.save(s);return {id:s.job.id,revision:s.revision,kind:s.job.kind,model,device:s.job.device,role:s.job.role,roleName:s.job.roleName,unified:s.job.unified,startedAt:now};
  });
  if(!claimed)return;
  if(claimed.pushOnly){let accepted=false;try{const entries=notificationEntries(claimed.result);if(entries.length&&claimed.device&&claimed.role){const stub=this.env.PUSH_DEVICES.get(this.env.PUSH_DEVICES.idFromName(claimed.device));const response=await stub.fetch("https://internal/send",{method:"POST",body:JSON.stringify({id:claimed.id,conversationId:claimed.role,name:claimed.roleName,messages:entries})});accepted=(await response.json()).ok===true}}catch{}await this.ctx.blockConcurrencyWhile(async()=>{const s=await this.load(),entry=s.outbox?.find(o=>o.id===claimed.id);if(s.revision===claimed.revision&&entry){entry.pushPending=false;entry.pushAccepted=accepted;await this.save(s)}});return}
  const ctrl=new AbortController();this.abort=ctrl;const timeout=setTimeout(()=>ctrl.abort(),120000);
  let result,error,stage="connect";
  try{
   const response=await fetch(claimed.model.url,{method:"POST",headers:claimed.model.headers,body:JSON.stringify(claimed.model.body),redirect:"manual",signal:ctrl.signal});
   stage="response";
   if([301,302,303,307,308].includes(response.status)){await response.body?.cancel().catch(()=>{});throw Error("model_redirect_"+response.status)}
   if(!response.ok){await response.body?.cancel().catch(()=>{});throw Error("model_http_"+response.status)}
   const raw=await readLimited(response,MAX_OUTPUT,true);
   stage="parse";
   if(raw?.error)throw Error("model_error");
   if(claimed.kind==="proactive")result={provider:claimed.model.provider,parsed:parsePlan(claimed.model.provider,raw,claimed.unified)};
   else {if(!textOf(claimed.model.provider,raw))throw Error("empty_model_reply");result={provider:claimed.model.provider,raw}}
  }catch(e){error=ctrl.signal.aborted?"model_timeout_or_cancelled":(e instanceof Error&&/^(model_http_\d+|model_redirect_\d+|model_error|payload_too_large|empty_response|empty_model_reply|invalid_proactive_reply|model_html_response|model_invalid_json|model_unexpected_stream)$/.test(e.message)?e.message:stage==="connect"?"model_connection_failed":stage==="response"?"model_response_read_failed":"model_response_parse_failed")}
  finally{clearTimeout(timeout);if(this.abort===ctrl)this.abort=null}
  let notification;
  await this.ctx.blockConcurrencyWhile(async()=>{
   const s=await this.load(),now=Date.now();
   if(s.revision!==claimed.revision||s.job?.id!==claimed.id||s.job.status!=="running")return;
   const record={id:s.job.id,kind:s.job.kind,createdAt:s.job.createdAt,finishedAt:now};
   if(claimed.kind==="proactive"&&s.schedule?.presence){const outcome=finishPresence(s.schedule,result?.parsed,now,error,claimed.startedAt);s.schedule=outcome.nextAt<s.schedule.expiresAt?{...s.schedule,presence:outcome.presence,nextAt:outcome.nextAt}:null;s.job=null;if(outcome.visible){const payload={provider:result.provider,parsed:outcome.parsed};s.outbox=[...(s.outbox||[]),{...record,status:"done",result:payload,device:claimed.device,role:claimed.role,roleName:claimed.roleName,pushPending:claimed.unified&&notificationEntries(payload).length>0}]}await this.save(s);return}
   if(error){s.job={...record,status:"failed",error};s.schedule=null}
   else if(claimed.kind==="proactive"&&s.schedule){
    const plan=result.parsed;
    const visible=plan.actions?.length>0||plan.messages.some(m=>typeof m==="string"?!!m.trim():typeof m?.text==="string"&&!!m.text.trim());
    if(visible){
     // Do not fabricate message IDs or send repeatedly against stale history.
     // Frontend must persist delivery then sync a fresh snapshot/revision.
     delete plan.nextCheckAt;s.job={...record,status:"done",result};s.schedule=null;
    }else{
     s.job=null;
     if(s.schedule.mode==="auto"&&plan.nextCheckAt===null)s.schedule=null;
     else{
      const proposed=Date.parse(plan.nextContactAt??plan.nextCheckAt);
      const delay=s.schedule.mode==="interval"?s.schedule.intervalMs:Number.isFinite(proposed)?Math.max(MIN,Math.min(DAY,proposed-now)):30*MIN;
      s.schedule.nextAt=now+delay;
      if(s.schedule.nextAt>=s.schedule.expiresAt)s.schedule=null;
     }
    }
   }else s.job={...record,status:"done",result};
   if(s.job?.status==="done"&&claimed.unified&&claimed.device&&claimed.role){
    const entries=notificationEntries(result);
    if(entries.length){s.job.pushPending=true;notification={id:s.job.id,conversationId:claimed.role,name:claimed.roleName,messages:entries}}
   }
   await this.save(s);
  });
  if(notification){
   let accepted=false;
   try{const stub=this.env.PUSH_DEVICES.get(this.env.PUSH_DEVICES.idFromName(claimed.device));const response=await stub.fetch("https://internal/send",{method:"POST",body:JSON.stringify(notification)});accepted=(await response.json()).ok===true}catch{}
   await this.ctx.blockConcurrencyWhile(async()=>{const s=await this.load();if(s.revision===claimed.revision&&s.job?.id===claimed.id){s.job.pushPending=false;s.job.pushAccepted=accepted;await this.save(s)}});
  }
 }
}
