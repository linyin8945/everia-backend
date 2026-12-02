import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import ipaddr from "ipaddr.js";
const MAX_INPUT=600000, MAX_OUTPUT=300000;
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

function textOf(p,raw){
 if(p==="gemini")return raw.candidates?.[0]?.content?.parts?.filter(x=>!x.thought).map(x=>x.text||"").join("")||"";
 if(p==="anthropic")return raw.content?.filter(x=>x.type==="text").map(x=>x.text).join("")||"";
 return raw.choices?.[0]?.message?.content||"";
}

async function readLimited(response,max,modelResponse=false){
 if(!response.body)throw Error("empty_response");const reader=response.body.getReader(),decoder=new TextDecoder();let size=0,body="";
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw Error("payload_too_large")}body+=decoder.decode(value,{stream:true})}body+=decoder.decode();try{return JSON.parse(body)}catch(e){if(modelResponse){if(/^\s*(?:<!doctype html|<html)/i.test(body))throw Error("model_html_response");if(/^\s*(?:data:|event:)/.test(body))throw Error("model_unexpected_stream");throw Error("model_invalid_json")}throw e}}finally{reader.releaseLock()}
}

export {checkRequest,readLimited};
function publicIp(address){
  try{return ipaddr.process(address).range()==="unicast"}catch{return false}
}
export async function generate(model){
  const url=new URL(model.url);
  let stage="connect";
  const signal=AbortSignal.timeout(95000);
  try{
    const addresses=await lookup(url.hostname,{all:true});
    if(!addresses.length||addresses.some(a=>!publicIp(a.address)))throw Error("model_private_address");
    const pinned=addresses[0];
    const raw=await new Promise((resolve,reject)=>{
      const req=httpsRequest(url,{method:"POST",headers:model.headers,agent:false,signal,autoSelectFamily:false,lookup:(_host,options,cb)=>options?.all?cb(null,[pinned]):cb(null,pinned.address,pinned.family)},res=>{
        stage="response";
        const status=res.statusCode||0;
        if(status<200||status>=300){res.destroy();reject(Error((status>=300&&status<400?"model_redirect_":"model_http_")+status));return}
        let size=0;const chunks=[];
        res.on("data",chunk=>{size+=chunk.length;if(size>MAX_OUTPUT){res.destroy();reject(Error("payload_too_large"))}else chunks.push(chunk)});
        res.on("error",reject);
        res.on("end",()=>{try{stage="parse";resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")))}catch{reject(Error("model_invalid_json"))}});
      });
      req.on("error",reject);req.end(JSON.stringify(model.body));
    });
    if(raw?.error)throw Error("model_error");
    if(!textOf(model.provider,raw))throw Error("empty_model_reply");
    return {provider:model.provider,raw};
  }catch(e){
    throw Error(signal.aborted?"model_timeout_or_cancelled":/^(model_http_\d+|model_redirect_\d+|model_error|payload_too_large|empty_model_reply|model_invalid_json|model_private_address)$/.test(e.message)?e.message:stage==="connect"?"model_connection_failed":stage==="response"?"model_response_read_failed":"model_response_parse_failed");
  }
}
