export const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Allow-Headers":"Authorization, Accept, Content-Type","Access-Control-Max-Age":"600","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
export function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json; charset=utf-8"}})}
export function preflight(){return new Response(null,{status:204,headers:cors})}
