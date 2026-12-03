import {presencePrompt} from './presence.js';
export function promptForSchedule(p,s,now){
 const q=structuredClone(p);
 const extra=(s.presence?presencePrompt(s.presence,now):"\n【后台自主联系】当前真实时间："+new Date(now).toISOString()+"。这不是 USER 新消息。自主判断是否联系，messages 可以为空；"+(s.unified?"保留原有互动协议，actions 由小手机同步时按权限执行，不声称本机业务已经执行。":"actions 必须为空，不执行任何本机业务，不声称已执行。")+"原有人设、关系、上下文与回复协议继续有效。"+(s.mode==="auto"?" 在同一 JSON 根对象附 nextCheckAt（未来 ISO 时间或 null，null 表示等待新上下文）；不为固定频率强制发送。优先识别近期双方真实达成的联系约定：若已到约定时间且仍然适用，自然履行约定；未到时间则按真实时间安排下一次检查，不要随意将一分钟等短期约定延后。区分角色已答应的约定与 USER 单方面提出但未获同意的要求。没有新消息不代表约定取消。":"")+"\n此前安排仅供参考："+(s.note||"无"));
 if(q.provider==="gemini")q.body.systemInstruction.parts.push({text:extra});
 else if(q.provider==="anthropic")q.body.system+=extra;
 else q.body.messages.find(m=>m.role==="system"&&typeof m.content==="string").content+=extra;
 return q;
}
export function textOf(p,raw){
 if(p==="gemini")return raw.candidates?.[0]?.content?.parts?.filter(x=>!x.thought).map(x=>x.text||"").join("")||"";
 if(p==="anthropic")return raw.content?.filter(x=>x.type==="text").map(x=>x.text).join("")||"";
 return raw.choices?.[0]?.message?.content||"";
}
export function parsePlan(p,raw,unified=false){
 let str=textOf(p,raw);if(typeof str!=="string"||!str.trim())throw Error("empty_model_reply");
 str=str.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,"");
 let data;try{data=JSON.parse(str)}catch{throw Error("invalid_proactive_reply")}if(!data||!Array.isArray(data.messages))throw Error("invalid_proactive_reply");
 return {...data,actions:unified&&Array.isArray(data.actions)?data.actions:[]};
}

export function notificationEntries(result){
 const data=result.parsed||(()=>{try{return JSON.parse(textOf(result.provider,result.raw).trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,""))}catch{return null}})();
 const entries=(Array.isArray(data?.messages)?data.messages:[]).filter(m=>typeof m==="string"||m&&!m.narration&&!["narration","heart","reasoning","analysis","thinking","event"].includes(m.kind)).map(m=>typeof m==="string"?m:m?.kind==="photo"?"[照片]":m?.kind==="voice"?"[语音]":m?.text).filter(x=>typeof x==="string"&&x.trim()&&!/^\s*(?:[\[【](?:角色此刻的动作与环境|线上动描|动作描写|心声|思维过程|思考过程)[\]】]|<(?:think|thinking|analysis)\b)/i.test(x)).slice(0,20);
 if(!entries.length&&Array.isArray(data?.actions)&&data.actions.length)entries.push("有一条新的互动消息");
 return entries;
}
