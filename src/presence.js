// Presence v2: bounded autonomous life timeline, independent of delivery receipts.
const MIN=60000,DAY=86400000;
const clean=(v,n=350)=>typeof v==="string"?v.trim().slice(0,n):"";
const timeOK=s=>/^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const dayOK=s=>/^\d{4}-\d{2}-\d{2}$/.test(s);
const norm=s=>s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu,"");
function local(now,zone){const parts=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(now));const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));return {date:p.year+"-"+p.month+"-"+p.day,time:p.hour+":"+p.minute}}
function records(raw){return (Array.isArray(raw)?raw:[]).filter(d=>dayOK(d?.date||"")).slice(-3).map(d=>({date:d.date,entries:(Array.isArray(d.entries)?d.entries:[]).slice(-16).flatMap(e=>{const time=clean(e?.time,5),title=clean(e?.title,100);return timeOK(time)&&title?[{time,title,detail:clean(e.detail),current:e.current===true}]:[]})}))}
export function makePresence(raw,nextAt,now){
 if(!raw||typeof raw!=="object"||(raw.chat!==true&&raw.schedule!==true))return undefined;
 let timezone=clean(raw.timezone,80)||"UTC";try{local(now,timezone)}catch{timezone="UTC"}
 const scheduleAt=Number(raw.scheduleNextAt);
 return {chat:raw.chat===true,schedule:raw.schedule===true,read:raw.read===true,timezone,records:records(raw.records),history:[],replyMax:Math.max(1,Math.min(20,Math.round(Number(raw.replyMax)||5))),chatAt:raw.chat?Math.max(now+1000,nextAt):0,scheduleAt:raw.schedule?Math.max(now+1000,Math.min(now+4*3600000,Number.isFinite(scheduleAt)&&scheduleAt>0?scheduleAt:now+1000)):0,checksDay:"",checks:0,failures:0};
}
export function presenceNext(p){return Math.min(...[p.chat&&p.chatAt,p.schedule&&p.scheduleAt].filter(Boolean))}
export function presenceDue(p,now){return {chat:p.chat&&p.chatAt<=now+1500,schedule:p.schedule&&p.scheduleAt<=now+1500}}
export function presencePrompt(p,now){
 const t=local(now,p.timezone),due=presenceDue(p,now);
 return "\n【Presence v2 生活引擎】以此处当前本地时间为准："+t.date+" "+t.time+"（"+p.timezone+"），覆盖快照中旧时间。此轮不是 USER 的新消息。此前离线期间角色已经发出的消息（不代表 USER 已阅读或回应）："+JSON.stringify(p.history.slice(-18))+"。不得重复发送、不得虚构 USER 回应。"+(due.chat?"按角色性格自主决定是否联系，messages 可为空。":"本轮只更新生活，messages 必须为空。")+" actions 必须为空：离线阶段不执行交易、来电等本机操作。"+(due.schedule?" 可在同一根对象附 scheduleUpdate:{\"entries\":[{\"time\":\"HH:mm\",\"title\":\"短活动\",\"detail\":\"可空\",\"current\":true}],\"nextMinutes\":60}；最多3项，只记录今天截至此刻已经发生或正在发生的事，无变化返回空数组，不重复或编造 USER 行为；正常30-60分钟，忙碌60-120分钟，睡眠120-240分钟。":" 本轮无需日程更新。")+(due.schedule||p.read?" 已有日程："+JSON.stringify(p.records)+(p.read?"。聊天可自然参考。":"。仅用于日程更新，不作为聊天记忆。"):"")+" 可附 nextCheckAt（未来 ISO 时间或 null），角色没有联系意愿也可保持沉默。保留聊天原有 JSON、动描和心声协议，不将内部字段写入消息。";
}
const internal=x=>/^\s*(?:[\[【](?:角色此刻的动作与环境|线上动描|动作描写|心声|思维过程|思考过程)[\]】]|<(?:think|thinking|analysis)\b)/i.test(x);
export function finishPresence(schedule,raw,now,error,startedAt=now){
 const p=structuredClone(schedule.presence),t=local(now,p.timezone),due=presenceDue(p,startedAt);
 if(p.checksDay!==t.date){p.checksDay=t.date;p.checks=0}
 p.checks++;
 if(error){p.failures=(p.failures||0)+1;const wait=[2,5,15,60][Math.min(3,p.failures-1)]*MIN;if(due.chat)p.chatAt=now+wait;if(due.schedule)p.scheduleAt=now+wait;return {presence:p,nextAt:presenceNext(p)}}
 p.failures=0;
 const messages=due.chat?(Array.isArray(raw?.messages)?raw.messages:[]).slice(0,p.replyMax).flatMap(m=>{const text=clean(typeof m==="string"?m:m?.text,2000);if(!text||internal(text)||p.history.some(h=>h.text===text&&h.kind===(m?.kind||"text")&&now-Date.parse(h.at)<3600000)||m?.narration||["narration","heart","reasoning","analysis","thinking","event"].includes(m?.kind))return [];return [{text,...(["photo","voice"].includes(m?.kind)?{kind:m.kind}:{}),...(typeof m?.translation==="string"?{translation:clean(m.translation,2000)}:{}),...(Array.isArray(m?.photoSubjects)?{photoSubjects:m.photoSubjects.filter(x=>x==="char"||x==="user")}:{})}] } ):[];
 const parsed={messages,actions:[]};
 if(messages.length){const narration=clean(raw.narration,2000);if(narration){parsed.narration=narration;parsed.narrationAfter=Math.max(0,Math.min(messages.length,Math.round(Number(raw.narrationAfter)||0)))}if(raw.heart&&JSON.stringify(raw.heart).length<8000)parsed.heart=raw.heart;p.history=[...p.history,...messages.map(m=>({at:new Date(now).toISOString(),text:m.text,kind:m.kind||"text"}))].slice(-18)}
 if(due.chat){const proposed=Date.parse(raw?.nextContactAt??raw?.nextCheckAt),delay=schedule.mode==="interval"?schedule.intervalMs:raw?.nextCheckAt===null?120*MIN:Number.isFinite(proposed)?Math.max(MIN,Math.min(12*3600000,proposed-now)):30*MIN;p.chatAt=now+delay}
 if(due.schedule){const rawUpdate=raw?.scheduleUpdate,day=p.records.find(d=>d.date===t.date),old=day?.entries||[],last=old.at(-1),seen=new Set(old.map(e=>e.time+"|"+norm(e.title)));
 const fresh=(Array.isArray(rawUpdate?.entries)?rawUpdate.entries:[]).slice(0,3).flatMap(e=>{const time=clean(e?.time,5),title=clean(e?.title,100),k=time+"|"+norm(title);if(!timeOK(time)||time>t.time||!title||seen.has(k)||last&&time<last.time||last&&norm(title)===norm(last.title))return [];seen.add(k);return [{time,title,detail:clean(e.detail),current:e.current===true}]}).sort((a,b)=>a.time.localeCompare(b.time));
 const nextMinutes=Math.max(30,Math.min(240,Number(rawUpdate?.nextMinutes)||60));p.scheduleAt=now+nextMinutes*MIN;
 if(fresh.length){const all=[...old.map(e=>({...e,current:false})),...fresh].slice(-16);all.forEach((e,i)=>e.current=e.current&&i===all.length-1);p.records=[...p.records.filter(d=>d.date!==t.date),{date:t.date,entries:all}].slice(-3);parsed.scheduleUpdate={date:t.date,cutoff:t.time,entries:fresh,nextMinutes}}
 }
 if(p.checks>=96){const nextDay=now+Math.max(MIN,(1440-(Number(t.time.slice(0,2))*60+Number(t.time.slice(3))))*MIN);if(p.chat)p.chatAt=Math.max(p.chatAt,nextDay);if(p.schedule)p.scheduleAt=Math.max(p.scheduleAt,nextDay)}
 return {presence:p,nextAt:presenceNext(p),parsed,visible:messages.length>0||!!parsed.scheduleUpdate};
}
