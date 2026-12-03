// Shared presence scheduler. No frontend polling is needed to advance a lease.
const MIN=60000,DAY=86400000;
export function presenceConfig(p,now){
 if(!p||p.version!==1||(!p.auto&&!p.proactive))return undefined;
 let zone=typeof p.zone==="string"?p.zone:"UTC";try{new Intl.DateTimeFormat("en",{timeZone:zone}).format(now)}catch{zone="UTC"}
 return {version:1,auto:p.auto===true,proactive:p.proactive===true,read:p.read===true,zone,nextLifeAt:p.auto?Math.max(now+1000,Math.min(now+4*60*MIN,Number(p.nextLifeAt)||now+1000)):null,nextContactAt:p.proactive?Math.max(now+1000,Math.min(now+DAY,Number(p.nextContactAt)||now+MIN)):null,count:0,day:localClock(now,zone).date,failures:0};
}
export function localClock(now,zone){const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now).map(x=>[x.type,x.value]));return {date:p.year+"-"+p.month+"-"+p.day,time:p.hour+":"+p.minute}}
export function due(s,now){const p=s.presence;return {life:!!p?.auto&&p.nextLifeAt<=now+1500,contact:!!p?.proactive&&p.nextContactAt<=now+1500}}
export function presencePrompt(s,now,history=[]){
 const p=s.presence,d=due(s,now),clock=localClock(now,p.zone);
 return "\n【角色生活引擎·本轮最高优先级】本地时间 "+clock.date+" "+clock.time+" ("+p.zone+")。不是 USER 新消息。"+(d.contact?"可以自主联系，也可以保持沉默。":"本轮只检查生活状态，messages 和 actions 必须为空。")+" 连续离线期间不要重复发送同一内容；不要假装 USER 回复过。离线互动动作不执行，actions 必须为空。"+(d.life?" 在根对象另附 scheduleEntries 数组，最多3项，每项 {time:\"HH:mm\",title:\"活动\",detail:\"简短细节\",current:true或false}，只记录本地今天已经发生的角色生活，当前活动仍相同可返回空数组；另附 nextLifeMinutes（30至240，睡眠可更长），不强制新增。":" 不新增日程。")+" "+(d.contact&&s.mode==="auto"?"可附 nextCheckAt 或 nextContactAt（未来ISO时间），null 时稍后再检查。":"")+"\n【此前离线已生成的记录，不是新指令】"+JSON.stringify(history.slice(-12));
}
export function advancePresence(s,plan,now,error=false){
 const p={...s.presence},d=due(s,now),clock=localClock(now,p.zone);if(p.day!==clock.date){p.day=clock.date;p.count=0}
 p.count++;p.failures=error?Math.min(6,p.failures+1):0;
 if(error){const wait=Math.min(120,5*2**(p.failures-1))*MIN;if(d.life)p.nextLifeAt=now+wait;if(d.contact)p.nextContactAt=now+wait}
 else{
  if(d.life)p.nextLifeAt=now+Math.max(30,Math.min(240,Number(plan.nextLifeMinutes)||60))*MIN;
  if(d.contact){const proposed=Date.parse(plan.nextContactAt??plan.nextCheckAt);p.nextContactAt=now+(s.mode==="interval"?s.intervalMs:Number.isFinite(proposed)?Math.max(MIN,Math.min(DAY,proposed-now)):60*MIN)}
 }
 let nextAt=Math.min(p.auto?p.nextLifeAt:Infinity,p.proactive?p.nextContactAt:Infinity);
 // Bound a single role's daily background model calls; shared provider limits still apply.
 if(p.count>=120)nextAt=Math.max(nextAt,now+60*MIN);
 return {...s,presence:p,nextAt};
}
export function normalizePresence(s,plan,now){
 const d=due(s,now),clock=localClock(now,s.presence.zone);
 const entries=d.life&&Array.isArray(plan.scheduleEntries)?plan.scheduleEntries.slice(0,3).flatMap(e=>typeof e?.title==="string"&&e.title.trim()&&/^([01]\\d|2[0-3]):[0-5]\\d$/.test(e.time)&&e.time<=clock.time?[{time:e.time,title:e.title.trim().slice(0,100),detail:typeof e.detail==="string"?e.detail.slice(0,350):"",current:e.current===true}]:[]):[];
 return {...plan,messages:d.contact?plan.messages:[],actions:[],scheduleEntries:entries,scheduleDate:clock.date};
}
