const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Accept, Content-Type",
  "Access-Control-Max-Age": "600",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {status, headers: {...cors, "Content-Type": "application/json; charset=utf-8"}});
}
async function sameSecret(a, b) {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([a,b].map(s => crypto.subtle.digest("SHA-256", encoder.encode(s))));
  const x = new Uint8Array(left), y = new Uint8Array(right);
  let difference = 0;
  for (let i=0; i<x.length; i++) difference |= x[i] ^ y[i];
  return difference === 0;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/v1\/roles\/([a-zA-Z0-9_-]{1,128})\/([a-zA-Z0-9_-]{1,128})\/(state|manual|schedule|cancel|ack)$/);
    const push = url.pathname.match(/^\/v1\/push\/([a-zA-Z0-9_-]{1,128})\/(key|subscribe|preferences|disable|test)$/);
    if (url.pathname !== "/health" && !match && !push) return json({error:"not_found"},404);
    if (request.method === "OPTIONS") return new Response(null,{status:204,headers:cors});
    if (request.method !== ((match && match[3]!=="state") || (push && push[2]!=="key") ? "POST" : "GET")) return json({error:"method_not_allowed"},405);
    const secret = env.EVERIA_SECRET;
    if (typeof secret !== "string" || secret.trim().length < 32) return json({error:"secret_not_configured"},503);
    const auth = request.headers.get("Authorization") || "";
    if (!auth.startsWith("Bearer ") || auth.length > 4096 || !await sameSecret(auth.slice(7),secret)) {
      return json({error:"unauthorized"},401);
    }
    if (push){const stub=env.PUSH_DEVICES.get(env.PUSH_DEVICES.idFromName(push[1]));const res=await stub.fetch("https://internal/"+push[2],{method:request.method,headers:{"x-everia-origin":url.origin},body:request.method==="POST"?request.body:undefined});return new Response(res.body,{status:res.status,headers:{...cors,"Content-Type":"application/json; charset=utf-8"}})}
    if (!match) return json({service:"everia-backend",version:1,build:"0.5.0-alpha.1-cloudflare",ok:true,capabilities:["durable-chat-v1","proactive-v1","unified-reply-v1","web-push-v1","presence-v2"]});
    const stub = env.CHAT_TASKS.get(env.CHAT_TASKS.idFromName(match[1]+":"+match[2]));
    const response = await stub.fetch("https://internal/"+match[3], {method:request.method,headers:{"x-everia-device":match[1],"x-everia-role":match[2]},body:request.method==="POST"?request.body:undefined});
    return new Response(response.body,{status:response.status,headers:{...cors,"Content-Type":"application/json; charset=utf-8"}});
  },
};
export { ChatTasks } from "./chat-tasks.js";
export { PushDevice } from "./push-device.js";
